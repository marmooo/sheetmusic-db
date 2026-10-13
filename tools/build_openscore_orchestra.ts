#!/usr/bin/env -S deno run -A
/** build_openscore_orchestra.ts — OpenScore Orchestra コーパスを取り込む。
 *
 *   コーパス名: OpenScore Orchestra（OpenScore の第 3 本＝管弦楽作品、約 100 楽章）
 *   配布元: https://github.com/markGotham/hauptstimme （= vendor/hauptstimme）
 *     ※ 同じリポジトリには "Hauptstimme"（主旋律の human 注釈）も同梱されているが、
 *       本ビルドが取り込むのはスコア側の OpenScore Orchestra のみ。
 *       論文/DOI: "Hauptstimme" and the "OpenScore Orchestra", doi:10.5281/zenodo.15425749
 *
 * 上流の各スコア .mxl は、主旋律（hauptstimme）の指定を「赤い歌詞」
 * （<lyric color="#FF0000">…）として重ねている。ライセンスが本体と異なる
 * （スコア本体 = CC0 / 注釈 = CC-By-SA）ため、配布するのは
 *
 *   1. 注釈（赤 lyric のみ）を取り除いた .mxl …… docs/mxl/OpenScoreOrchestra/…
 *   2. その .mxl から MuseScore で生成した .mid …… docs/mid/OpenScoreOrchestra/…
 *
 * 注釈は色つき lyric だけで、それ以外に color 属性を持つ要素は無い（全 96 曲で確認）。
 * 実歌詞（無着色、20,083 件）・音符・書式は無改変で残す。MIDI も CC0 の
 * 無注釈版から生成するので、注釈由来の _melody.mxl / *.csv / *.mm.json / *.mscz は
 * 取り込まない。
 *
 * 使い方:
 *   deno run -A tools/build_openscore_orchestra.ts [--workers N] [--force]
 *
 *   生成済みの .mxl / .mid はスキップする（冪等）。--force で作り直す。
 *   変換に失敗した曲（= 音が出ない MIDI）は .mid を残さず、索引にも載せない。
 */

import { existsSync } from "@std/fs";
import { basename, dirname, join } from "@std/path";
import AdmZip from "adm-zip";
import { Buffer } from "node:buffer";
import { countNoteOns, parseSmf } from "./smf.ts";

/** コレクション id = docs/{mid,mxl}/<id> と vendor/<id>.json に対応する。 */
const COLLECTION = "OpenScoreOrchestra";
/** 上流は配布リポジトリ名（vendor/hauptstimme）のまま。コーパス名とは別。 */
const SRC = join("vendor", "hauptstimme", "data");
const MXL_MIME = "application/vnd.recordare.musicxml";
const CONVERT_TIMEOUT_MS = 300_000;
const PROBE_TIMEOUT_MS = 60_000;
const EXTRACT_CACHE = join("vendor", ".mxl-tmp", "mscore");
const MSCORE_NAMES = ["mscore", "mscore4portable", "musescore", "MuseScore4"];
const RED = "#FF0000";

/** 注釈の歌詞はこの色だけ。それ以外の color 属性はコーパス内に存在しない。 */
const LYRIC_WITH_COLOR = /<lyric\b[^>]*\bcolor\s*=\s*"[^"]*"[^>]*>[\s\S]*?<\/lyric>/g;

/** 上流の creator 文字列 → composer.tsv のキーと生没年（サイトの慣習に合わせる）。 */
const COMPOSERS: Record<string, { name: string; born: string; died: string }> = {
  "Bach, Johann Sebastian": { name: "Johann Sebastian Bach", born: "1685", died: "1750" },
  "Beach, Amy": { name: "Amy Beach", born: "1867", died: "1944" },
  "Beethoven, Ludwig van": { name: "Ludwig van Beethoven", born: "1770", died: "1827" },
  "Brahms, Johannes": { name: "Johannes Brahms", born: "1833", died: "1897" },
  "Bruckner, Anton": { name: "Anton Bruckner", born: "1824", died: "1896" },
  "Haydn, Franz Joseph": { name: "Joseph Haydn", born: "1732", died: "1809" },
  // 表記ゆれ（"姓, 名" と "名 姓" が混在）は両方キーにする。
  "Lili Boulanger": { name: "Lili Boulanger", born: "1893", died: "1918" },
  "Boulanger, Lili": { name: "Lili Boulanger", born: "1893", died: "1918" },
  "Franz Schubert": { name: "Franz Schubert", born: "1797", died: "1828" },
  "Schubert, Franz": { name: "Franz Schubert", born: "1797", died: "1828" },
};

type Runner = { cmd: string[]; env: Record<string, string> };

interface Entry {
  title: string;
  file: string;
  composer: string;
  born: string;
  died: string;
  source: string;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** 赤 lyric（注釈）だけを取り除く。残った歌詞には一切触れない。 */
function stripAnnotations(xml: string): { xml: string; removed: number } {
  let removed = 0;
  const out = xml.replace(LYRIC_WITH_COLOR, (block) => {
    const head = block.slice(0, block.indexOf(">") + 1);
    if (!head.toLowerCase().includes(RED.toLowerCase())) return block;
    removed++;
    return "";
  });
  return { xml: out, removed };
}

/** mxl（zip）の中のスコア本体のパス。 */
function rootfile(z: AdmZip): string {
  const entry = z.getEntries().find((e) => e.entryName === "META-INF/container.xml");
  if (!entry) throw new Error("META-INF/container.xml が無い");
  const m = new TextDecoder().decode(entry.getData()).match(/full-path="([^"]+)"/);
  if (!m) throw new Error("container.xml から rootfile を読めない");
  return m[1];
}

/** MXL 仕様では先頭に非圧縮の mimetype が必須（上流は持っていないので付与する）。 */
function repackMxl(src: AdmZip, scoreXml: string, dst: string): void {
  const tmp = dst + ".tmp";
  try {
    const zout = new AdmZip(undefined, { noSort: true });
    const mt = zout.addFile("mimetype", Buffer.from(MXL_MIME, "utf-8"));
    mt.header.method = 0; // STORED
    zout.addFile("META-INF/container.xml", src.readFile("META-INF/container.xml")!);
    for (const e of src.getEntries()) {
      if (e.entryName === "mimetype" || e.entryName === "META-INF/container.xml") continue;
      if (e.isDirectory) continue;
      zout.addFile(e.entryName, e.entryName === rootfile(src) ? Buffer.from(scoreXml, "utf-8") : e.getData());
    }
    zout.writeZip(tmp);
    Deno.renameSync(tmp, dst);
  } finally {
    try {
      Deno.removeSync(tmp);
    } catch { /* tmp が無い */ }
  }
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1].trim()) : "";
}

/** MusicXML のメタデータから索引 1 件分を作る。movement-number/-title が
 *  入れ替わっている曲がある（B Minor Mass の一部）ので数字かどうかで戻す。 */
function metadata(xml: string, stem: string): { title: string; composer: string; born: string; died: string; source: string } {
  const workTitle = tag(xml, "work-title");
  const workNumber = tag(xml, "work-number");
  let movementNumber = tag(xml, "movement-number");
  let movementTitle = tag(xml, "movement-title");
  if (movementNumber && !/^\d/.test(movementNumber) && /^\d/.test(movementTitle)) {
    [movementNumber, movementTitle] = [movementTitle, movementNumber];
  }

  let title = workTitle || movementTitle || stem;
  if (workNumber) title += `, ${workNumber}`;
  if (movementNumber) title += ` (${movementNumber})`;
  if (movementTitle && movementTitle !== workTitle) title += `. ${movementTitle}`;

  // type="composer" の creator のみ（他の creator は無いが念のため）。
  const m = xml.match(/<creator\b[^>]*type="composer"[^>]*>([\s\S]*?)<\/creator>/);
  const composerRaw = (m ? decodeEntities(m[1].trim()) : "").replace(/\s+/g, " ");
  const c = COMPOSERS[composerRaw];
  if (!c) throw new Error(`composer.tsv に載っていない作曲者表記: "${composerRaw}"`);
  return { title, composer: c.name, born: c.born, died: c.died, source: tag(xml, "source") };
}

function baseEnv(): Record<string, string> {
  return { ...Deno.env.toObject(), QT_QPA_PLATFORM: "offscreen" };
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
    return { code: out.code, stdout: new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr) };
  } catch (err) {
    if (
      err instanceof Deno.errors.TimedOut ||
      (err instanceof Error && err.name.includes("Abort"))
    ) return "timeout";
    return "error";
  }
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

/** `--version` が exit 0 になるか。AppImage は読み込み状況で一度失敗することが
 *  ある（実測: 同じものを続けて叩いても code 0 / タイムアウトが混ざる）ので
 *  少し待ってから再試行する。 */
async function probeVersion(cmd: string[], env: Record<string, string>): Promise<boolean> {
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

/** mscore の実行コマンド。無ければ null（README の手順を案内して終了する）。 */
async function findMscore(root: string): Promise<Runner | null> {
  const env = baseEnv();
  const images: string[] = [];
  try {
    for await (const e of Deno.readDir(join(root, "tools"))) {
      if (e.isFile && e.name.endsWith(".AppImage")) images.push(join(root, "tools", e.name));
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

/** .mxl → .mid。音が出ない MIDI は残さない（理由文字列を返す）。 */
async function toMidi(src: string, dst: string, runner: Runner): Promise<string | null> {
  const tmp = dst.slice(0, -4) + ".tmp.mid";
  try {
    const r = await runCapture([...runner.cmd, "-o", tmp, src], {
      env: runner.env, timeoutMs: CONVERT_TIMEOUT_MS,
    });
    if (r === "timeout") return `timeout >${CONVERT_TIMEOUT_MS / 1000}s`;
    if (r === "error") return "spawn error";
    if (r.code !== 0 || !existsSync(tmp) || Deno.statSync(tmp).size === 0) {
      return `exit=${r.code} ${r.stdout.trim().split("\n").slice(-3).join(" | ")}`;
    }
    const bytes = Deno.readFileSync(tmp);
    let notes = 0;
    try {
      notes = countNoteOns(parseSmf(bytes));
    } catch (err) {
      return `MIDI parse error: ${err}`;
    }
    if (notes === 0) return "note-on が無い（音が出ない）";
    Deno.renameSync(tmp, dst);
    return null;
  } finally {
    try {
      Deno.removeSync(tmp);
    } catch { /* tmp が無い */ }
  }
}

/** 親ディレクトリ一式を返す（作業は .mxl の作成 → MIDI 変換の順で行う）。 */
function jobs(): { src: string; outRel: string; mxl: string; mid: string }[] {
  const out: { src: string; outRel: string; mxl: string; mid: string }[] = [];
  const stack = [SRC];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of Deno.readDirSync(dir)) {
      const p = join(dir, e.name);
      if (e.isDirectory) {
        stack.push(p);
        continue;
      }
      if (!e.name.endsWith(".mxl") || e.name.includes("_melody")) continue;
      const parts = p.slice(SRC.length + 1).split("/");
      // data/<作曲者>/<作品>/<楽章>/<ファイル>.mxl（1 曲のみ data/<作曲者>/<作品>/<ファイル>.mxl）
      const composer = parts[0];
      const work = parts.length === 4 ? parts[1] : "";
      const outRel = [composer, work, parts[parts.length - 1]].filter(Boolean).join("/");
      out.push({
        src: p,
        outRel,
        mxl: join("docs", "mxl", COLLECTION, outRel),
        mid: join("docs", "mid", COLLECTION, outRel.replace(/\.mxl$/, ".mid")),
      });
    }
  }
  return out.sort((a, b) => a.outRel.localeCompare(b.outRel));
}

async function main(): Promise<number> {
  let workers = 3;
  let force = false;
  const args = Deno.args;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") force = true;
    else if (args[i] === "--workers") workers = parseInt(args[++i] ?? "3", 10) || 3;
  }

  const root = dirname(Deno.realPathSync(import.meta.dirname!));
  const work = jobs();
  if (work.length === 0) {
    console.log(`build_openscore_orchestra: ${SRC} に .mxl が無い（vendor/hauptstimme を clone してください）`);
    return 0;
  }

  // 1. 注釈を除いた .mxl を docs/mxl へ（メタデータもここで拾う）。
  const entries: Entry[] = [];
  let mxlOk = 0;
  let mxlSkip = 0;
  let removedTotal = 0;
  for (const j of work) {
    let meta: { title: string; composer: string; born: string; died: string; source: string };
    try {
      const zin = new AdmZip(j.src);
      const xml = new TextDecoder().decode(zin.readFile(rootfile(zin))!);
      meta = metadata(xml, basename(j.outRel).replace(/\.mxl$/, ""));
      if (force || !existsSync(j.mxl) || Deno.statSync(j.mxl).size === 0) {
        const { xml: stripped, removed } = stripAnnotations(xml);
        Deno.mkdirSync(dirname(j.mxl), { recursive: true });
        repackMxl(zin, stripped, j.mxl);
        removedTotal += removed;
        mxlOk++;
      } else {
        mxlSkip++;
      }
    } catch (err) {
      console.log(`warning: ${j.src}: ${err}`);
      continue;
    }
    entries.push({
      title: meta.title,
      file: `${COLLECTION}/${j.outRel.replace(/\.mxl$/, ".mid")}`,
      composer: meta.composer,
      born: meta.born,
      died: meta.died,
      source: meta.source,
    });
  }

  // 2. 無注釈 .mxl → .mid（docs/mxl の実物から作るので、配布物の正当性もここで確かまる）。
  const runner = await findMscore(root);
  let convOk = 0;
  let convSkip = 0;
  const failed = new Set<string>();
  if (runner === null) {
    console.log(
      "WARNING: MuseScore (mscore) が無いので .mid を生成しません（.mxl は生成済み）。\n" +
        "         MuseScore を入れるか、MuseScore-*.AppImage を tools/ に置くか、\n" +
        "         MSCORE=/path/to/mscore を設定してください（README.md 参照）。",
    );
  } else {
    const targets = work.filter((j) => existsSync(j.mxl));
    let next = 0;
    const worker = async () => {
      while (true) {
        const i = next++;
        if (i >= targets.length) return;
        const j = targets[i];
        if (!force && existsSync(j.mid) && Deno.statSync(j.mid).size > 0) {
          convSkip++;
          continue;
        }
        Deno.mkdirSync(dirname(j.mid), { recursive: true });
        const err = await toMidi(j.mxl, j.mid, runner!);
        if (err === null) convOk++;
        else {
          failed.add(j.outRel);
          console.log(`warning: ${j.mid}: ${err}`);
          try {
            Deno.removeSync(j.mid);
          } catch { /* 生成されていない */ }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, workers) }, () => worker()));
  }

  // 3. 索引 json（音が出ない MIDI のエントリは残さない）。
  const listed = entries.filter((e) => !failed.has(e.file.slice(COLLECTION.length + 1).replace(/\.mid$/, ".mxl")));
  // composer.tsv に無い作曲者名は localize.js が info.composer を消してしまうので検証する。
  const tsv = Deno.readTextFileSync("composer.tsv")
    .trimEnd().split("\n").map((row) => row.split("\t")[0]);
  const unknown = [...new Set(listed.map((e) => e.composer))].filter((c) => !tsv.includes(c));
  if (unknown.length) {
    console.log(`warning: composer.tsv に無い作曲者名（ja.json で composer が消えます）: ${unknown.join(", ")}`);
  }
  const json = JSON.stringify(listed, null, "\t") + "\n";
  await Deno.writeTextFile(join("vendor", `${COLLECTION}.json`), json);

  console.log(
    `build_openscore_orchestra: mxl +${mxlOk} (skip ${mxlSkip}, 注釈 ${removedTotal} 件除去) / ` +
      `mid +${convOk} (skip ${convSkip}, 失敗 ${failed.size}) / 索引 ${listed.length} 件` +
      (failed.size ? ` → vendor/${COLLECTION}.json から除外 ${failed.size} 曲` : ""),
  );
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
