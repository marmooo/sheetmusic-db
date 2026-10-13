#!/usr/bin/env -S deno run -A
/** extract_mutopia.ts — vendor/mutopia の .ly からスコア索引 json を作る。
 *
 * 出力: vendor/mutopia.json （build.js の jsonFiles が読む。旧 vendor/mutopia/list.json の後継）
 *
 * フィールドは .ly の \header（本体＝\score 外のもの）から取る。優先順位は
 * Mutopia の RDF (mp:*) が使っていた値と一致させるため、mutopia* 系を
 * 「キーが存在すればそちら」（値が空でも空を採用＝旧データの空扱いと揃える）、
 * 無いときだけ素のフィールド、という順にした。実測で確認した例:
 *
 *   swallows.ly   opus = "c. 1846", mutopiaopus = " "  → 旧 opus ""   … 空の
 *                 mutopiaopus を素の opus で埋めてはいけない
 *   djinns.ly     opus = "Op. 12",  mutopiaopus = "O 12" → 旧 opus "O 12"
 *   minuit.ly     poet = "Placide Clappeau (1808-1877)", mutopiapoet なし
 *                                                 → 旧 lyricist 同文
 *   defs.ly(k130) mutopiatitle/… は defs.ly 側にある → main のみを見ると取りこぼす
 *
 * composer は tools/mutopia_composers.json（legacy_mutopia_listup.js の
 * getComposerInfo を移植）→ tools/mutopia_composers_extra.json（GitHub 版で追加した
 * コード。**旧ツールの誤りの訂正もここ**。例: StainerJ は旧スクリプトに
 * `case "StainerJ":` が二重にあって後者が Franz Strauss を返すが、正しくは
 * John Stainer（旧 list.json の Love Divine の値と一致））の順に引き、
 * 無ければ plain な `composer = "Franz Abt (1819-1885)"` を解析する
 * （名前 + 括弧の年）。
 *
 * file は docs/mid/mutopia/ 以下の .ly 相対パス（flat な NNNN.mid は使わない）。
 * .mid がまだ無い main は出力しない（生成後に再実行する想定。build.sh は
 * generate → extract の順）。加えて「あるが再生できない」main も出力しない＝
 * .mid が parse でき、note-on を 1 つ以上持つことまで要求する（#midPlayable）。
 *
 * 使い方: deno run -A tools/extract_mutopia.ts [--all]
 *   --all … .mid の有無・中身に関わらず全 main を出す（索引の点検用）
 */

import { dirname, join } from "@std/path";
import { existsSync } from "@std/fs";
import {
  buildGraph,
  closureTexts,
  discoverMains,
  field,
  FTP_ROOT,
  parseHeaderFields,
  walkLyFiles,
} from "./mutopia_scan.ts";
import { countNoteOns, parseSmf } from "./smf.ts";

const REPO = dirname(dirname(Deno.realPathSync(import.meta.filename ?? import.meta.url)));
const OUT = join(REPO, "vendor", "mutopia.json");
const MID_ROOT = join(REPO, "docs", "mid", "mutopia");

interface ComposerInfo {
  composer: string;
  born?: string;
  died?: string;
}

function log(msg: string): void {
  Deno.stdout.writeSync(new TextEncoder().encode(msg + "\n"));
}

// ---------------------------------------------------------------------------
// license / composer
// ---------------------------------------------------------------------------

/** legacy_mutopia_listup.js の formatLicense を移植。 */
function formatLicense(license: string): string {
  if (license.startsWith("Creative Commons Attribution ")) {
    return "CC-BY-" + license.split(" ").at(-1);
  } else if (license === "Creative Commons Attribution") {
    return "CC-BY-4.0";
  } else if (license.startsWith("Creative Commons Attribution-ShareAlike ")) {
    return "CC-BY-SA-" + license.split(" ").at(-1);
  } else if (license === "Creative Commons Attribution-ShareAlike") {
    return "CC-BY-SA-4.0";
  }
  return license;
}

/** `"Franz Abt (1819-1885)"` → { composer: "Franz Abt", born, died } */
function parsePlainComposer(raw: string): ComposerInfo {
  const s = raw.trim();
  const m = /^(.*?)\s*[（(]\s*(\d{3,4})\s*[-–—]\s*(\d{3,4})\s*[）)]\s*$/.exec(s);
  if (m) return { composer: m[1].replace(/,\s*$/, "").trim(), born: m[2], died: m[3] };
  return { composer: s };
}

function loadTable(...paths: string[]): Map<string, ComposerInfo> {
  const m = new Map<string, ComposerInfo>();
  for (const p of paths) {
    const obj = JSON.parse(Deno.readTextFileSync(p)) as Record<string, ComposerInfo>;
    for (const [k, v] of Object.entries(obj)) m.set(k, v);
  }
  return m;
}

/** lowercased 作曲家名 → テーブルの正規 ComposerInfo（canonicalize 用） */
let CANONICAL = new Map<string, ComposerInfo>();

function setCanonicalTable(table: Map<string, ComposerInfo>): void {
  CANONICAL = new Map();
  for (const ci of table.values()) {
    if (ci.composer && !CANONICAL.has(ci.composer.toLowerCase())) {
      CANONICAL.set(ci.composer.toLowerCase(), ci);
    }
  }
}

/** 素の `composer = "… (1685-1750)"` から引いた表記をテーブルの正規表記に揃える。 */
function canonicalize(ci: ComposerInfo | undefined): ComposerInfo | undefined {
  if (!ci?.composer) return ci;
  const hit = CANONICAL.get(ci.composer.toLowerCase());
  if (!hit) return ci;
  return { composer: hit.composer, born: hit.born ?? ci.born, died: hit.died ?? ci.died };
}

/** 姓（最後の語）だけで「同じ人物か」を判定する。略記ゆれを拾うため
 *  ピリオドを空白扱いにし、分解ダイアクリティカルを落として比較する
 *  （実測: "G.F.Händel" ↔ "George Frideric Handel"）。 */
function personLastName(name: string): string {
  const folded = name.replace(/\./g, " ").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const tokens = folded.split(/\s+/).filter(Boolean);
  return tokens[tokens.length - 1] ?? "";
}

function samePersonName(a: string, b: string): boolean {
  const x = personLastName(a);
  const y = personLastName(b);
  return x.length > 0 && x === y;
}

// ---------------------------------------------------------------------------
// header → エントリ
// ---------------------------------------------------------------------------

interface Entry {
  title: string;
  composer?: string;
  born?: string;
  died?: string;
  opus?: string;
  lyricist?: string;
  instruments?: string;
  date?: string;
  style?: string;
  arranger?: string;
  source?: string;
  license?: string;
  file: string;
  id?: string;
  maintainer?: string;
  email?: string;
  web?: string;
}

/**
 * closure 全体（main から BFS）の本体 \header を合わせる。
 * 前のファイルが優先。k130 のような「defs.ly にしか header が無い」構成を拾う。
 *
 * closure に \header が 1 つも無ければ、main と同じディレクトリの header.ly /
 * header.ily を代用する。BWV1002 のパートファイル群（1-cello.ly 等）は
 * `1.ly` を include するがそれ自体に \header が無く、完全版の
 * solo-violin-partita-i.ly にしか include されない header.ly がある、という
 * 構成のため。
 */
function mergeFields(
  texts: { rel: string; text: string }[],
  mainRel: string,
  read: (ftpRel: string) => string | undefined,
): Map<string, string> {
  const merged = new Map<string, string>();
  for (const { text } of texts) {
    for (const [k, v] of parseHeaderFields(text)) {
      if (!merged.has(k)) merged.set(k, v);
    }
  }
  if (merged.has("mutopiatitle") || merged.has("title")) return merged;
  // タイトルが無い＝ header を一切持たないパートファイル。同じディレクトリの
  // header.ly / header.ily / defs.ly を代用する。
  const dir = mainRel.slice(0, mainRel.lastIndexOf("/") + 1);
  for (
    const name of [
      "header.ly",
      "header.ily",
      "Mutopia-Header.ly",
      "Mutopia-Header.ily",
      "common-defs.ly",
      "defs.ly",
      "defs.ily",
    ]
  ) {
    const t = read(dir + name);
    if (t === undefined) continue;
    for (const [k, v] of parseHeaderFields(t)) if (!merged.has(k)) merged.set(k, v);
    if (merged.has("mutopiatitle") || merged.has("title")) break;
  }
  return merged;
}

/** 楽章番号（1 始まり）。1 楽章だけなら undefined のままにする。 */
type Movement = { index: number } | undefined;

function buildEntry(
  rel: string,
  fields: Map<string, string>,
  table: Map<string, ComposerInfo>,
  mv?: Movement,
): Entry {
  // mutopia* キーが「存在する」限りそちらを採用（空でも空を採用する）
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      if (fields.has(k)) return (fields.get(k) ?? "").trim();
    }
    return undefined;
  };

  // 1 \score = 1 .midi。generate 側は2楽章目以降を `<rel>.m2.mid` … に切って
  // 出すので、索引も楽章ごとに1エントリずつ持つ（1本に連結すると「第3章だけ
  // 聞きたい」という用途に使えないため）。
  const suffix = mv && mv.index > 1 ? `.m${mv.index}` : "";
  const midPath = "mutopia/" + rel.slice(0, -3) + suffix + ".mid"; // .ly → .mid

  let composer: ComposerInfo | undefined;
  const code = fields.has("mutopiacomposer")
    ? (fields.get("mutopiacomposer") ?? "").trim()
    : undefined;
  if (code && table.has(code)) {
    composer = table.get(code)!;
  } else if (fields.has("composer")) {
    // 素のフィールドから引いたときは表記ゆれを正規化する。
    // （実測: 同じ GossecFJ で "François-Joseph GOSSEC" と "…Gossec" が混在）
    composer = canonicalize(parsePlainComposer(fields.get("composer") ?? ""));
    // .ly の composer は "D.Buxtehude" / "G.F.Händel" のような略記のまま**生没年を
    // 持たない**ことがある（実測 113 件）。Mutopia の ftp では第 1 コンポーネントが
    // composer コード（例: BuxtehudeD）なので、同じ人物と確認できる限りそこから
    // 正規表記と生没年を補う。生没年が著作権判定（build.js の filterCopyright）に
    // 使われる以上、略記のまま放置すると判定をすり抜けてしまうため。
    if (composer && !composer.born && !composer.died) {
      const info = table.get(rel.split("/")[0]);
      if (info?.composer && samePersonName(composer.composer, info.composer)) {
        composer = { composer: info.composer, born: info.born, died: info.died };
      }
    }
  }
  if (!composer?.composer) {
    // \header を一切持たないパートファイルがある（実測 226 件。BWV1002 の
    // 1-cello.ly 等。ヘッダを持つ 1.ly すら \header 無し）。ftp の第 1 コンポーネントは
    // Mutopia の composer コードそのものなので、そこから引き直す。
    const dirCode = rel.split("/")[0];
    if (table.has(dirCode)) composer = table.get(dirCode)!;
  }

  const baseTitle = pick("mutopiatitle", "title") ||
    rel.slice(rel.lastIndexOf("/") + 1, -3);
  // 楽章が複数あるときはタイトルに番号を足す（索引が同名で並ばないように）
  const title = mv && mv.index > 1 ? `${baseTitle} (${mv.index})` : baseTitle;

  const entry: Entry = {
    title,
    file: midPath,
  };
  if (composer?.composer) {
    entry.composer = composer.composer;
    if (composer.born) entry.born = composer.born;
    if (composer.died) entry.died = composer.died;
  }
  const opus = pick("mutopiaopus", "opus");
  if (opus) entry.opus = opus;
  const lyricist = pick("mutopiapoet", "poet", "lyricist");
  if (lyricist) entry.lyricist = lyricist;
  const instruments = pick("mutopiainstrument", "instrument", "for");
  if (instruments) entry.instruments = instruments;
  const date = pick("mutopiadate", "date");
  if (date) entry.date = date;
  const style = pick("mutopiastyle", "style");
  if (style) entry.style = style;
  const arranger = pick("arranger");
  if (arranger) entry.arranger = arranger;
  const source = pick("mutopiasource", "source");
  if (source) entry.source = source;
  const license = pick("license", "copyright");
  if (license) entry.license = formatLicense(license);
  const id = pick("footer");
  if (id) entry.id = id;
  const maintainer = pick("maintainer");
  if (maintainer) entry.maintainer = maintainer;
  const email = pick("maintainerEmail");
  if (email) entry.email = email;
  const web = pick("maintainerWeb");
  if (web) entry.web = web;
  return entry;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

/** .mid が「再生できる」か。null = 問題なし、文字列 = 除外理由。
 *
 * ファイルが在るだけでは JSON に入れない。生成時の assess() は「連結後の
 * note-on が 0 でないこと」まで見ているが、あれ以降の世代の .mid も
 * docs/mid/mutopia に残っているため、索引を作る直前に実物を検査する。
 * パース不能・0 ノート・空ファイルは索引から落とす（＝その楽曲は
 * MIDI 未整備として扱う）。 */
function midPlayable(path: string): string | null {
  let size: number;
  try {
    size = Deno.statSync(path).size;
  } catch {
    return "missing";
  }
  if (size === 0) return "empty file";
  try {
    const n = countNoteOns(parseSmf(Deno.readFileSync(path)));
    if (n === 0) return "no note-on";
    return null;
  } catch (e) {
    return `unparsable (${e instanceof Error ? e.message : String(e)})`;
  }
}

async function main(): Promise<number> {
  const emitAll = Deno.args.includes("--all");
  Deno.chdir(REPO);

  const table = loadTable(
    join(REPO, "tools", "mutopia_composers.json"),
    join(REPO, "tools", "mutopia_composers_extra.json"),
  );
  setCanonicalTable(table);

  const files = await walkLyFiles();
  const g = await buildGraph(files);
  const mains = await discoverMains(g);
  log(`extract_mutopia: ${mains.length} mains`);

  const entries: Entry[] = [];
  const missing: string[] = [];
  const broken = new Map<string, string>(); // rel → 除外理由（再生できない .mid）
  const noComposer: string[] = [];
  let noFooter = 0;
  let noTitle = 0;

  for (const m of mains) {
    const base = join(MID_ROOT, m.rel.slice(0, -3));
    // 1 \score = 1 .midi。2 楽章目以降は generate 側が `.m2.mid` … に切り出して
    // いるので、楽章ごとに列挙して1エントリずつ作る。
    const mvs: { index: number; path: string }[] = [];
    if (existsSync(base + ".mid")) mvs.push({ index: 1, path: base + ".mid" });
    for (let k = 2;; k++) {
      const p = `${base}.m${k}.mid`;
      if (!existsSync(p)) break;
      mvs.push({ index: k, path: p });
    }
    if (!emitAll) {
      if (mvs.length === 0) {
        missing.push(m.rel);
        continue;
      }
      const ok: { index: number; path: string }[] = [];
      for (const x of mvs) {
        const why = midPlayable(x.path);
        if (why === null) ok.push(x);
        else broken.set(`${m.rel} (mv${x.index})`, why);
      }
      // 再生できる楽章が 1 つも無ければ main ごと落とす
      if (ok.length === 0) continue;
      mvs.length = 0;
      mvs.push(...ok);
    } else if (mvs.length === 0) {
      // --all は .mid の有無に関わらず全 main を出す（索引の点検用）
      mvs.push({ index: 1, path: base + ".mid" });
    }
    const fields = mergeFields(
      closureTexts(g, m),
      m.rel,
      (ftpRel) => g.text.get(FTP_ROOT + "/" + ftpRel),
    );
    for (let i = 0; i < mvs.length; i++) {
      const entry = buildEntry(
        m.rel,
        fields,
        table,
        mvs[i].index > 1 ? { index: mvs[i].index } : undefined,
      );
      // 欠損統計は main につき1回（先頭の楽章）だけ数える
      if (i === 0) {
        if (!entry.composer) noComposer.push(m.rel);
        if (!entry.id) noFooter++;
        if (fields.has("mutopiatitle") || fields.has("title")) {
          // ok
        } else noTitle++;
      }
      entries.push(entry);
    }
  }

  // rel の辞書順（build.js の minify/filter 後も並びが安定なように）
  entries.sort((a, b) => a.file.localeCompare(b.file));

  await Deno.writeTextFile(OUT, JSON.stringify(entries, null, "\t") + "\n");
  log(`extract_mutopia: wrote ${entries.length} entries -> vendor/mutopia.json`);
  if (missing.length) {
    log(`  (skipped ${missing.length} mains without .mid — rerun after generate)`);
    if (missing.length <= 40) {
      for (const x of missing) log(`    no-mid: ${x}`);
    } else {
      for (const x of missing.slice(0, 40)) log(`    no-mid: ${x}`);
      log(`    ... and ${missing.length - 40} more`);
    }
  }
  if (broken.size) {
    log(`  (skipped ${broken.size} mains whose .mid does not play — excluded from index)`);
    let shown = 0;
    for (const [rel, why] of broken) {
      if (shown++ >= 40) {
        log(`    ... and ${broken.size - 40} more`);
        break;
      }
      log(`    bad-mid: ${rel}: ${why}`);
    }
  }
  if (noComposer.length) {
    log(`  warning: ${noComposer.length} entries without composer`);
    for (const x of noComposer.slice(0, 20)) log(`    no-composer: ${x}`);
  }
  if (noFooter) log(`  note: ${noFooter} entries without footer/id`);
  if (noTitle) log(`  note: ${noTitle} entries without title (filename used)`);
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
