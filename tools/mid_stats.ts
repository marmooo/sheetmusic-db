#!/usr/bin/env -S deno run -A
/** mid_stats.ts — docs/mid 配下の .mid の再生時間とテンポの統計を出す。
 *
 * 尺は SMF のテンポマップ（FF 51）を積分して算出する。音声合成は使わないので
 * 数千ファイルでも一瞬で終わる。
 *
 *   deno run -A tools/mid_stats.ts                      # mutopia 全体
 *   deno run -A tools/mid_stats.ts docs/mid/mutopia/ClementiM
 */
import { parseSmf, type Smf } from "./smf.ts";

const root = Deno.args[0] ?? "docs/mid/mutopia";

interface Stat {
  sec: number;
  /** 最初のテンポ（µs/quarter）。無ければ null */
  firstUs: number | null;
  rel: string;
}

function stat(buf: Uint8Array, rel: string): Stat {
  const smf: Smf = parseSmf(buf);
  const div = smf.division;
  const tempos: [number, number][] = [];
  let maxTick = 0;
  for (const t of smf.tracks) {
    for (const e of t) {
      if (e.tick > maxTick) maxTick = e.tick;
      if (e.bytes[0] === 0xff && e.bytes[1] === 0x51 && e.bytes.length >= 6) {
        tempos.push([e.tick, (e.bytes[3] << 16) | (e.bytes[4] << 8) | e.bytes[5]]);
      }
    }
  }
  tempos.sort((a, b) => a[0] - b[0]);
  let sec = 0;
  let prev = 0;
  let us = 500_000; // テンポ指定が無ければ LilyPond は 60 BPM を書くが、
                    // ここでは SMF の規定値 120 BPM を使う
  for (const [tick, u] of tempos) {
    sec += ((tick - prev) * us) / (div * 1e6);
    prev = tick;
    us = u;
  }
  sec += ((maxTick - prev) * us) / (div * 1e6);
  return { sec, firstUs: tempos.length ? tempos[0][1] : null, rel };
}

const rows: Stat[] = [];
async function walk(dir: string): Promise<void> {
  for await (const e of Deno.readDir(dir)) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory) await walk(p);
    else if (e.isFile && e.name.endsWith(".mid")) {
      try {
        rows.push(stat(Deno.readFileSync(p), p.slice(root.length + 1)));
      } catch {
        // 読めないもの（生成中・破損）は落とす
      }
    }
  }
}
await walk(root);

const secs = rows.map((r) => r.sec).sort((a, b) => a - b);
const n = secs.length;
const fmt = (s: number) => `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, "0")}s`;
const pct = (p: number) => secs[Math.min(n - 1, Math.floor(n * p))];
console.log(`root: ${root}`);
console.log(`files: ${n}  total: ${fmt(secs.reduce((a, b) => a + b, 0))}`);
console.log(
  `min ${fmt(secs[0])} / p25 ${fmt(pct(0.25))} / median ${fmt(pct(0.5))} / ` +
    `p75 ${fmt(pct(0.75))} / p90 ${fmt(pct(0.9))} / p99 ${fmt(pct(0.99))} / max ${fmt(secs[n - 1])}`,
);

const bands: [string, (s: number) => boolean][] = [
  ["<1m", (s) => s < 60],
  ["1-2m", (s) => s >= 60 && s < 120],
  ["2-3m", (s) => s >= 120 && s < 180],
  ["3-5m", (s) => s >= 180 && s < 300],
  ["5-10m", (s) => s >= 300 && s < 600],
  ["10-30m", (s) => s >= 600 && s < 1800],
  [">30m", (s) => s >= 1800],
];
console.log("--- length ---");
for (const [label, f] of bands) {
  const c = secs.filter(f).length;
  console.log(`  ${label.padEnd(7)} ${String(c).padStart(5)} (${((c / n) * 100).toFixed(1)}%)`);
}

const hist = new Map<number, number>();
for (const r of rows) hist.set(r.firstUs ?? -1, (hist.get(r.firstUs ?? -1) ?? 0) + 1);
console.log("--- initial tempo (top 10) ---");
for (const [us, c] of [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
  const label = us < 0 ? "(no tempo event)" : `${(60e6 / us).toFixed(1)} BPM`;
  console.log(`  ${String(c).padStart(5)}  ${label}`);
}

const long = rows.filter((r) => r.sec >= 600).sort((a, b) => b.sec - a.sec);
console.log(`--- longest (${long.length} files over 10m, top 10) ---`);
for (const r of long.slice(0, 10)) {
  const bpm = r.firstUs ? `${(60e6 / r.firstUs).toFixed(0)}BPM` : "-";
  console.log(`  ${fmt(r.sec).padStart(8)}  initial ${bpm.padEnd(6)}  ${r.rel}`);
}
