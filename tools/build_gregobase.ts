#!/usr/bin/env -S deno run -A
/** build_gregobase.ts — GregoBaseCorpus（グレゴリオ聖歌、gabc）を取り込む。
 *
 *   コーパス名: GregoBaseCorpus v0.4（Bas Cornelissen、9,130 曲の gabc）
 *   配布元:     https://github.com/bacor/gregobasecorpus
 *               （リリース zip を vendor/ に手で置く。README.md 参照）
 *   ライセンス: CC0-1.0（Corpus README に明記）
 *
 *   gabc → MusicXML / MIDI の変換は `tools/gabc.ts` の自前パーサで行う
 *   （gregorio バイナリには依存しない）。音高モデル・変化字の持続・クリスム
 *   解釈は gregorio v6.0.0 のソースで確認し、全 9,130 曲を
 *   `gregorio -F dump` と突合して検証した（--verify 参照）。
 *
 *   MusicXML の記譜方針（実験で決定。検証: verovio 6.4 と MuseScore 4.7）:
 *     - 4 線譜（`<staff-lines>4</staff-lines>`。両レンダラが尊重することを確認）
 *     - 拍子は `<senza-misura/>`。可変拍子（1 句=1 小節の <beats>N</beats>）や
 *       固定 4/4 は verovio がクラッシュする（MusicXML に <time> 数値を書くと
 *       壊れる dev ビルド）ので使わない。
 *     - 句点（divisio maior `:`）と終止（`::`）で小節を割り、小節線を
 *       light-light / light-heavy で表現。divisio minor は小節内の
 *       regular バー、minima は dotted バー。
 *     - 音価: プンクトゥム＝四分音符、モラ（`.`）＝二分音符。
 *
 *   .mid は MusicXML 経由ではなく同じ音価モデルから直接 SMF を書く
 *   （テンポ 120BPM・Choir Aahs。MuseScore 経由の MIDI と音高シーケンスが
 *   一致することを確認済み）。音の出ない MIDI は原則発生しないが、
 *   念のため note-on 数を検査して載せ替えない。
 *
 *   冪等（生成済みの .mxl / .mid はスキップ、--force で作り直し）。
 *   失敗（音符が無い・複数声部など）は gregobasecorpus-failures.log に記録して
 *   続行する。
 *
 * 使い方:
 *   deno run -A tools/build_gregobase.ts [--force] [--limit N]
 *       [--zip <path>] [--no-mxl] [--no-mid] [--verify]
 *
 *   --zip <path> … 配布 zip の場所（既定 vendor/gregobasecorpus-v0.4.zip、
 *                  環境変数 GREGOBASE_ZIP でも指定可）
 *   --verify     … 全曲を `gregorio -F dump` と突合（音高列・区切り線列）。
 *                  gregorio 6.x が必要（通常ビルドでは未使用）。
 */

import { existsSync } from "@std/fs";
import { dirname, join } from "@std/path";
import AdmZip from "adm-zip";
import { Buffer } from "node:buffer";
import { countNoteOns, parseSmf } from "./smf.ts";
import { chantToMusicXml, chantToSmf, parseGabc, type Chant } from "./gabc.ts";

/** コレクション id = docs/{mid,mxl}/<id> と vendor/<id>.json に対応する。 */
const COLLECTION = "gregobasecorpus";
/** 配布 zip（vendor/ に手で置く。README.md 参照）。 */
const DEFAULT_ZIP = join("vendor", "gregobasecorpus-v0.4.zip");
const MXL_MIME = "application/vnd.recordare.musicxml";
const FAIL_LOG = `${COLLECTION}-failures.log`;
/** 索引の file 用プレフィックス（docs/mid からの相対）。 */
const MID_DIR = COLLECTION;

/** MXL 仕様では先頭に非圧縮の mimetype が必須。 */
function packMxl(xml: string, stem: string, dst: string): void {
  const tmp = dst + ".tmp";
  try {
    const z = new AdmZip(undefined, { noSort: true });
    const mt = z.addFile("mimetype", Buffer.from(MXL_MIME, "utf-8"));
    mt.header.method = 0; // STORED
    z.addFile(
      "META-INF/container.xml",
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?>\n<container><rootfiles>` +
          `<rootfile full-path="${stem}.xml" media-type="application/vnd.recordare.musicxml+xml"/>` +
          `</rootfiles></container>\n`,
        "utf-8",
      ),
    );
    z.addFile(`${stem}.xml`, Buffer.from(xml, "utf-8"));
    z.writeZip(tmp);
    Deno.renameSync(tmp, dst);
  } finally {
    try {
      Deno.removeSync(tmp);
    } catch { /* tmp が無い */ }
  }
}

/** 失敗レコード（TSV・上書き再生成。冪等）。 */
function writeFailureLog(lines: string[]): void {
  if (lines.length === 0) {
    try {
      Deno.removeSync(FAIL_LOG);
    } catch { /* 無かった */ }
    return;
  }
  Deno.writeTextFileSync(FAIL_LOG, lines.join("\n") + "\n");
}

/** 複数声部の gabc（音符列に `|` が入る）。tools/gabc.ts は単声部のみ対応。 */
function isMultiVoice(chant: Chant, raw: string): boolean {
  void chant;
  const body = raw.split("%%").slice(1).join("%%");
  // 括弧の中に `|` が現れたら複数声部（歌詞内の記号ではない）。
  for (const m of body.matchAll(/\(([^()]*)\)/g)) {
    if (m[1].includes("|")) return true;
  }
  return false;
}

interface Job {
  id: string;
  title: string;
  source: string;
  mxl: string;
  mid: string;
}

interface Args {
  force: boolean;
  limit: number;
  zipPath: string;
  noMxl: boolean;
  noMid: boolean;
  verify: boolean;
}

function parseArgs(): Args {
  const args = Deno.args;
  const a: Args = {
    force: false,
    limit: 0,
    zipPath: Deno.env.get("GREGOBASE_ZIP") ?? DEFAULT_ZIP,
    noMxl: false,
    noMid: false,
    verify: false,
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") a.force = true;
    else if (args[i] === "--no-mxl") a.noMxl = true;
    else if (args[i] === "--no-mid") a.noMid = true;
    else if (args[i] === "--verify") a.verify = true;
    else if (args[i] === "--limit") a.limit = parseInt(args[++i] ?? "0", 10) || 0;
    else if (args[i] === "--zip") a.zipPath = args[++i] ?? a.zipPath;
  }
  return a;
}

/* ------------------------- gregorio 突合（--verify） ------------------------- */

/** gregorio の bar 列挙値 → gabc.ts の分類。 */
function classifyDumpBar(n: number): string {
  if (n === 2 || n === 15 || n === 17 || n === 18) return "minima"; // MINIMA(_HIGH)/MINIMIS(_HIGH)
  if (n === 1 || n === 14 || n >= 19) return "minima"; // VIRGULA(_HIGH)/括弧付き
  if (n === 3 || (n >= 6 && n <= 13)) return "minor"; // MINOR(_D1..D8)
  if (n === 4 || n === 16) return "major"; // MAIOR(_DOTTED)
  if (n === 5) return "final";
  return `?${n}`;
}

/** dump テキストから「音高列（字母）」と「区切り線列」を取り出す。
 *
 *  pitch 行は GRE_NOTE と GRE_CUSTOS（`z0`・手動クストス）の両方に付くが、
 *  クストスは実音ではないので GRE_NOTE のものだけを数える。 */
function parseDump(text: string): { pitches: string[]; bars: string[] } {
  const pitches: string[] = [];
  const bars: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const t = line.match(/type\s+\d+\s+\((GRE_\w+)\)/);
    if (t) {
      current = t[1];
      continue;
    }
    const p = line.match(/^\s*pitch\s+([a-z?])\s*$/);
    if (p) {
      if (current === "GRE_NOTE") pitches.push(p[1]);
      continue;
    }
    const b = line.match(/^\s*bar\s+(\d+)\s/);
    if (b) bars.push(classifyDumpBar(+b[1]));
  }
  return { pitches, bars };
}

interface VerifyResult {
  ok: number;
  pitchMismatch: string[];
  barMismatch: string[];
  gregorioErrors: string[];
  missing: string[];
}

async function verifyAgainstGregorio(
  entries: { id: string; raw: string }[],
  workers: number,
): Promise<VerifyResult> {
  const res: VerifyResult = { ok: 0, pitchMismatch: [], barMismatch: [], gregorioErrors: [], missing: [] };
  const tmpDir = join("vendor", ".gregobase-tmp");
  Deno.mkdirSync(tmpDir, { recursive: true });
  let next = 0;
  const worker = async (wid: number) => {
    const wdir = join(tmpDir, `w${wid}`);
    Deno.mkdirSync(wdir, { recursive: true });
    while (true) {
      const i = next++;
      if (i >= entries.length) return;
      const { id, raw } = entries[i];
      const chant = parseGabc(raw);
      // 自前パーサの音高列（字母へ戻す）と区切り線列。
      const mine: string[] = [];
      const myBars: string[] = [];
      for (const t of chant.tokens) {
        if (t.k === "note") mine.push("abcdefghijklmnp"[t.pos - 3] ?? "?");
        else if (t.k === "bar") myBars.push(t.kind);
      }
      const gabcPath = join(wdir, "t.gabc");
      const dumpPath = "t.dump";
      await Deno.writeTextFile(gabcPath, raw);
      const cmd = new Deno.Command("gregorio", {
        args: ["-F", "dump", "t.gabc", "-o", dumpPath],
        cwd: wdir,
        stdout: "piped",
        stderr: "piped",
      });
      const out = await cmd.output();
      const stderr = new TextDecoder().decode(out.stderr);
      if (out.code !== 0 || !existsSync(join(wdir, dumpPath))) {
        res.missing.push(`${id}\tgregorio exit=${out.code} ${stderr.trim().slice(0, 120)}`);
        continue;
      }
      if (stderr.trim()) res.gregorioErrors.push(`${id}\t${stderr.trim().split("\n")[0]}`);
      const dumpOnDisk = join(wdir, dumpPath);
      const dump = await Deno.readTextFile(dumpOnDisk);
      try {
        Deno.removeSync(dumpOnDisk);
      } catch { /* already removed */ }
      const { pitches, bars } = parseDump(dump);
      if (pitches.length !== mine.length || pitches.some((v, j) => v !== mine[j])) {
        const at = pitches.findIndex((v, j) => v !== mine[j]);
        res.pitchMismatch.push(
          `${id}\tlen gregorio=${pitches.length} mine=${mine.length} firstDiff=${at}` +
            (at >= 0 ? ` gregorio=${pitches.slice(at, at + 8).join("")} mine=${mine.slice(at, at + 8).join("")}` : ""),
        );
      } else if (bars.length !== myBars.length || bars.some((v, j) => v !== myBars[j])) {
        const at = bars.findIndex((v, j) => v !== myBars[j]);
        res.barMismatch.push(
          `${id}\tlen gregorio=${bars.length} mine=${myBars.length} firstDiff=${at}` +
            (at >= 0 ? ` gregorio=${bars.slice(at, at + 6)} mine=${myBars.slice(at, at + 6)}` : ""),
        );
      } else {
        res.ok++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, workers) }, (_, i) => worker(i)));
  return res;
}

/* ------------------------------- main ------------------------------- */

async function main(): Promise<number> {
  const a = parseArgs();
  if (!existsSync(a.zipPath)) {
    console.log(
      `build_gregobase: ${a.zipPath} が無い（https://github.com/bacor/gregobasecorpus の\n` +
        `           リリース zip を vendor/ に置く。--zip <path> / GREGOBASE_ZIP=<path> でも\n` +
        `           指定できる。README.md 参照）`,
    );
    return 0;
  }

  const zip = new AdmZip(a.zipPath);
  const entries = zip.getEntries()
    .filter((e) => !e.isDirectory && /^gabc\/\d+\.gabc$/.test(e.entryName))
    .sort((x, y) => x.entryName.localeCompare(y.entryName));
  if (entries.length === 0) {
    console.log(`build_gregobase: ${a.zipPath} に gabc/*.gabc が無い`);
    return 0;
  }

  // 1. zip から読み出して .mxl / .mid を作る。
  const failures: string[] = [];
  const jobs: Job[] = [];
  let mxlOk = 0, mxlSkip = 0, midOk = 0, midSkip = 0;
  let parsedAll: Array<{ id: string; raw: string }> | null = null;
  if (a.verify) parsedAll = [];

  for (const entry of entries) {
    const id = entry.entryName.match(/(\d+)\.gabc$/)![1];
    if (a.limit && jobs.length >= a.limit) break;
    const raw = new TextDecoder().decode(entry.getData());
    if (a.verify) parsedAll!.push({ id, raw });

    let chant: Chant;
    try {
      chant = parseGabc(raw);
    } catch (err) {
      failures.push(`${id}\tparse error\t${err}`);
      continue;
    }
    if (isMultiVoice(chant, raw)) {
      failures.push(`${id}\t複数声部（gabc 内に | 区切り）は未対応`);
      continue;
    }
    let noteCount = 0;
    for (const t of chant.tokens) if (t.k === "note") noteCount++;
    if (noteCount === 0) {
      failures.push(`${id}\t音符が無い（空の本体）`);
      continue;
    }

    const title = chant.headers["name"] ?? "";
    const source = chant.headers["_gregobase_url"] ??
      `https://gregobase.selapa.net/chant.php?id=${id}`;
    const mxl = join("docs", "mxl", COLLECTION, `${id}.mxl`);
    const mid = join("docs", "mid", COLLECTION, `${id}.mid`);

    try {
      if (!a.noMxl && (a.force || !existsSync(mxl) || Deno.statSync(mxl).size === 0)) {
        Deno.mkdirSync(dirname(mxl), { recursive: true });
        const xml = chantToMusicXml(chant, { mode: "C", title });
        packMxl(xml, id, mxl);
        mxlOk++;
      } else if (!a.noMxl) mxlSkip++;

      if (!a.noMid) {
        if (a.force || !existsSync(mid) || Deno.statSync(mid).size === 0) {
          Deno.mkdirSync(dirname(mid), { recursive: true });
          const smf = chantToSmf(chant);
          // 音の出ない MIDI は残さない（原則発生しないが検査はする）。
          if (countNoteOns(parseSmf(smf)) === 0) {
            failures.push(`${id}\tnote-on が無い MIDI`);
            continue;
          }
          await Deno.writeFile(mid, smf);
          midOk++;
        } else midSkip++;
      }
    } catch (err) {
      failures.push(`${id}\t生成エラー\t${err}`);
      continue;
    }

    jobs.push({ id, title, source, mxl, mid });
  }

  // 2. 索引 json（音の出ない .mid のエントリは載せない＝build.js のツリー生成が
  //    実物ファイルで判定するので、ここでは生成できた曲だけを載せる）。
  const listed = jobs.map((j) => ({
    title: j.title,
    source: j.source,
    file: `${MID_DIR}/${j.id}.mid`,
  }));
  // composer は collections.json でも索引でも持たない（GregoBase に作曲者情報が
  // 無いため。build.js の complementTable / localize.js の経路は使わない）。
  await Deno.writeTextFile(
    join("vendor", `${COLLECTION}.json`),
    JSON.stringify(listed, null, "\t") + "\n",
  );

  writeFailureLog(failures);

  // 3. --verify: gregorio -F dump と全曲突合。
  let verifyLine = "";
  if (a.verify && parsedAll) {
    console.log(`build_gregobase: gregorio と突合中（${parsedAll.length} 曲）...`);
    const r = await verifyAgainstGregorio(parsedAll, 4);
    verifyLine = ` / verify: ok=${r.ok} 音高不一致=${r.pitchMismatch.length} 区切り不一致=${r.barMismatch.length}` +
      ` gregorio側エラー=${r.gregorioErrors.length} 実行不能=${r.missing.length}`;
    for (const [label, list] of [
      ["pitch-mismatch", r.pitchMismatch],
      ["bar-mismatch", r.barMismatch],
      ["gregorio-error", r.gregorioErrors],
      ["gregorio-missing", r.missing],
    ] as const) {
      if (list.length) {
        Deno.writeTextFileSync(`${FAIL_LOG}.${label}`, list.join("\n") + "\n");
        console.log(`  ${label}: ${list.length} 件 → ${FAIL_LOG}.${label}`);
      }
    }
  }

  console.log(
    `build_gregobase: mxl +${mxlOk} (skip ${mxlSkip}) / mid +${midOk} (skip ${midSkip}) / ` +
      `索引 ${listed.length} 件（対象 ${entries.length} 曲中、失敗 ${failures.length}）${verifyLine}`,
  );
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
