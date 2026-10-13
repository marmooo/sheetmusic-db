#!/usr/bin/env -S deno run -A
/** generate_openscore_midi.ts — OpenScore (Lieder / StringQuartets) の .mid を
 * MuseScore (mscore) で生成する。
 *
 * vendor/<coll>.json に載るスコアのうち .mid 無しのものを、隣接する .mscx
 * （無ければ .mscz）から変換して vendor/<coll>/... に書き出す。
 * 生成物は build.sh の次の工程 tools/copy_openscore.ts が docs/ へコピーする。
 *
 * mscore の探索順:
 *   1. 環境変数 MSCORE（実行ファイルのパス、または PATH 上のコマンド名）
 *   2. PATH 上の mscore / mscore4portable / musescore / MuseScore4
 *   3. tools/ 配下の *.AppImage
 *      （AppImage はリポジトリに含められないため各自配置＝README 参照。
 *        直接実行できない環境（FUSE 無し等）では一度だけ展開して AppRun を使う）
 *
 * mscore が見つからない場合は警告を出して終了コード 0（build は継続する。
 * 該当 .mid は生成されず、mxl には影響しない）。
 *
 * 使い方:
 *   deno run -A tools/generate_openscore_midi.ts [--workers N] [--force]
 */

import { existsSync } from "@std/fs";
import { basename, dirname, join } from "@std/path";

const COLLECTIONS = ["Lieder", "StringQuartets"];
const EXTRACT_CACHE = join("vendor", ".mxl-tmp", "mscore"); // AppImage 展開先（1回だけ）
const MSCORE_NAMES = ["mscore", "mscore4portable", "musescore", "MuseScore4"];
const CONVERT_TIMEOUT_MS = 300_000; // 秒/曲
const PROBE_TIMEOUT_MS = 60_000;

type Runner = { cmd: string[]; env: Record<string, string> };

function baseEnv(): Record<string, string> {
  return { ...Deno.env.toObject(), QT_QPA_PLATFORM: "offscreen" }; // ヘッドレス変換
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

async function runCapture(
  cmd: string[],
  opts: { env: Record<string, string>; cwd?: string; timeoutMs: number },
): Promise<{ code: number; stdout: string } | "timeout" | "error"> {
  try {
    const out = await new Deno.Command(cmd[0], {
      args: cmd.slice(1),
      env: opts.env,
      cwd: opts.cwd,
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(opts.timeoutMs),
    }).output();
    return { code: out.code, stdout: decode(out.stdout) + decode(out.stderr) };
  } catch (err) {
    if (
      err instanceof Deno.errors.TimedOut ||
      (err instanceof Error && err.name.includes("Abort"))
    ) {
      return "timeout";
    }
    return "error";
  }
}

/** `--version` が exit 0 になるか。AppImage は環境の状況で一度失敗することが
 *  ある（実測: 同じ AppImage を続けて叩くと code 0 / タイムアウトが混ざる）ので、
 *  少し待ってから再試行する。 */
async function probeVersion(cmd: string[], env: Record<string, string>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1_000 * attempt));
    const r = await runCapture([...cmd, "--version"], { env, timeoutMs: PROBE_TIMEOUT_MS });
    if (r !== "timeout" && r !== "error" && r.code === 0) return true;
  }
  return false;
}

/** AppImage から展開した AppRun の場所（初回だけ `--appimage-extract` する）。 */
function appRunFor(root: string, appimage: string): string {
  return join(root, EXTRACT_CACHE, basename(appimage).replace(/\.AppImage$/, ""), "squashfs-root", "AppRun");
}

function which(name: string): string | null {
  if (name.includes("/")) return existsSync(name) ? name : null;
  for (const dir of (Deno.env.get("PATH") ?? "").split(":")) {
    if (!dir) continue;
    const p = join(dir, name);
    try {
      const st = Deno.statSync(p);
      if (st.isFile && (st.mode ?? 0) & 0o111) return p;
    } catch { /* not found in this dir */ }
  }
  return null;
}

/** mscore の実行コマンド（argv 先頭を含む list）を返す。無ければ null。 */
async function findMscore(root: string): Promise<Runner | null> {
  const env = baseEnv();
  const images: string[] = [];
  // tools/ 配下の AppImage
  try {
    for await (const e of Deno.readDir(join(root, "tools"))) {
      if (e.isFile && e.name.endsWith(".AppImage")) {
        images.push(join(root, "tools", e.name));
      }
    }
  } catch { /* no tools dir */ }

  const candidates: string[] = [];
  const explicit = Deno.env.get("MSCORE");
  if (explicit) {
    const p = which(explicit);
    if (p) candidates.push(p);
  }
  for (const name of MSCORE_NAMES) {
    const p = which(name);
    if (p) candidates.push(p);
  }
  // 展開済みの AppRun は FUSE を通らず起動も速いので最優先にする
  for (const img of images) {
    const apprun = appRunFor(root, img);
    if (existsSync(apprun)) candidates.push(apprun);
  }
  for (const img of images) candidates.push(img);

  for (const cand of candidates) {
    if (await probeVersion([cand], env)) return { cmd: [cand], env };
    // AppImage は直接実行できない場合がある → 展開して AppRun を試す
    if (cand.endsWith(".AppImage") && existsSync(cand)) {
      const apprun = appRunFor(root, cand);
      if (!existsSync(apprun)) {
        console.log(`extracting ${basename(cand)} (first run only) ...`);
        Deno.mkdirSync(dirname(apprun), { recursive: true });
        const r = await runCapture([cand, "--appimage-extract"], {
          env,
          cwd: dirname(apprun),
          timeoutMs: PROBE_TIMEOUT_MS * 5,
        });
        if (r === "timeout" || r === "error" || r.code !== 0) continue;
      }
      if (await probeVersion([apprun], env)) return { cmd: [apprun], env };
    }
  }
  return null;
}

/** 1曲変換。成功したら dst にアトミックで置き換えて null、失敗理由文字列を返す。 */
async function convert(src: string, dst: string, runner: Runner): Promise<string | null> {
  const tmp = dst.endsWith(".mid") ? dst.slice(0, -4) + ".tmp.mid" : dst + ".tmp";
  try {
    const r = await runCapture([...runner.cmd, "-o", tmp, src], {
      env: runner.env,
      timeoutMs: CONVERT_TIMEOUT_MS,
    });
    if (r === "timeout") return `timeout >${CONVERT_TIMEOUT_MS / 1000}s`;
    if (r === "error") return "spawn error";
    if (r.code === 0 && existsSync(tmp) && Deno.statSync(tmp).size > 0) {
      Deno.renameSync(tmp, dst);
      return null;
    }
    const tail = r.stdout.trim().split("\n").slice(-3).join(" | ");
    return `exit=${r.code} ${tail}`;
  } finally {
    try {
      Deno.removeSync(tmp);
    } catch { /* tmp が無い */ }
  }
}

async function main(): Promise<number> {
  let workers = 3;
  let force = false;
  const args = Deno.args;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") force = true;
    else if (args[i] === "--workers") workers = parseInt(args[++i] ?? "3", 10) || 3;
  }

  // import.meta.dirname は tools/ 自身（dirname は1回だけ）
  const root = dirname(Deno.realPathSync(import.meta.dirname!));

  const jobs: [string, string][] = []; // (src, dst)
  let noSource = 0;
  for (const coll of COLLECTIONS) {
    const listPath = join(root, "vendor", `${coll}.json`);
    if (!existsSync(listPath)) {
      console.log(`skip ${coll}: ${listPath} not found`);
      continue;
    }
    const entries = JSON.parse(await Deno.readTextFile(listPath)) as { file: string }[];
    for (const entry of entries) {
      const rel = entry.file.split("/").slice(1).join("/"); // "<coll>/..." → vendor/<coll>/ 以下
      const stem = rel.slice(0, rel.lastIndexOf("."));
      const dst = join(root, "vendor", coll, stem + ".mid");
      if (existsSync(dst) && !force) continue;
      const src = [".mscx", ".mscz"]
        .map((ext) => join(root, "vendor", coll, stem + ext))
        .find((p) => existsSync(p));
      if (!src) {
        noSource++;
        console.log(`warning: no mscx/mscz for ${coll}/${rel}`);
        continue;
      }
      jobs.push([src, dst]);
    }
  }

  if (jobs.length === 0) {
    console.log(`generate_openscore_midi: nothing to do (missing source: ${noSource})`);
    return 0;
  }

  const found = await findMscore(root);
  if (found === null) {
    console.log(
      "WARNING: MuseScore (mscore) not found — skipping OpenScore MIDI generation.\n" +
        "         Install MuseScore, or place a MuseScore-*.AppImage in tools/, or set\n" +
        "         MSCORE=/path/to/mscore (see README.md). " +
        `(${jobs.length} scores affected; mxl unaffected.)`,
    );
    return 0;
  }

  const runner: Runner = found;
  console.log(`generate_openscore_midi: ${jobs.length} scores with ${runner.cmd.join(" ")}`);

  let ok = 0;
  let fail = 0;
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= jobs.length) return;
      const [src, dst] = jobs[i];
      const err = await convert(src, dst, runner);
      if (err === null) ok++;
      else {
        fail++;
        console.log(`warning: ${src}: ${err}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, workers) }, () => worker()));

  console.log(`generate_openscore_midi: converted ${ok}, failed ${fail}, no source ${noSource}`);
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
