#!/usr/bin/env -S deno run -A
/** mutopia_scan.ts — Mutopia (vendor/mutopia/ftp) の .ly 構造を解析する共有モジュール。
 *
 * ここで定義する概念:
 *
 *   main    … 誰にも \include されない .ly（= LilyPond を実行すべき単位）。
 *             k130-score.ly のように複数楽章を含むもの、k130-flute1.ly のように
 *             1楽器分だけのパート譜もここに含まれる（旧 crawl も同じ粒度だった）。
 *   closure … main から \include で到達できるファイル全体（main 自身を含む）。
 *             \score は main ではなく common.ily 等に入っていることがあるため、
 *             「演奏対象かどうか」は closure 全体で判定する。
 *
 * \include の解決は「その \include を書いたファイルのディレクトリ」相対
 * （cwd ではない）。実測済みなので、相対レイアウトを保ったままコピーすれば
 * `../foo.ily` 之类も壊れない。
 *
 * 依存: なし（標準ライブラリのみ）。
 */

export const FTP_ROOT = "vendor/mutopia/ftp";

// ---------------------------------------------------------------------------
// Ly テキストの字句解析
// ---------------------------------------------------------------------------

export type Tok =
  | { t: "open"; pos: number } // {
  | { t: "close"; pos: number } // }
  | { t: "word"; v: string; pos: number } // \score, \midi, header, ...
  | { t: "str"; v: string; pos: number } // "..."
  | { t: "other"; v: string; pos: number }; // その他の記号・空白

const WORD_RE = /[A-Za-z@][A-Za-z0-9_\-]*/y;

/**
 * Ly テキストをトークン列にする。
 *
 * - `%` 以降行末はコメント。ただし `%{ ... %}` はブロックコメント（改行可）。
 *   これを行コメントとして扱うと `\layout { %{ Use LilyPond defaults %} }` の
 *   閉じ `}` がコメントに飲み込まれて波括弧の対応が崩れ、結果として
 *   `\score` に二重の `\midi` が注入されて LilyPond が余分な .midi を出す
 *   （実測: BWV1010 が 7 楽章なのに 8 ファイル、うち gigue が複製）。
 * - `"..."` はエスケープを考慮した文字列トークン
 * - `{` `}` は必ず単独トークン（ブレースマッチング用）
 * - `\score` のように `\`+英数字は1つの word（先頭の `\` を含む）
 *
 * コメントと文字列の中身はトークンとして保持されるが、それらの中の `{` `}` や
 * `\score` は構造として解釈されない（＝コメントアウトされたスコアを無視できる）。
 */
export function tokenizeLy(text: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "%") {
      if (text[i + 1] === "{") {
        // ブロックコメント %{ ... %}（改行をまたぐ）。対応が無い場合は行コメント扱い。
        const end = text.indexOf("%}", i + 2);
        const j = end < 0 ? -1 : end + 2;
        if (j > 0) {
          toks.push({ t: "other", v: text.slice(i, j), pos: i });
          i = j;
          continue;
        }
      }
      let j = i;
      while (j < n && text[j] !== "\n") j++;
      toks.push({ t: "other", v: text.slice(i, j), pos: i });
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n) {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === '"') {
          j++;
          break;
        }
        j++;
      }
      toks.push({ t: "str", v: text.slice(i, j), pos: i });
      i = j;
      continue;
    }
    if (c === "{") {
      toks.push({ t: "open", pos: i });
      i++;
      continue;
    }
    if (c === "}") {
      toks.push({ t: "close", pos: i });
      i++;
      continue;
    }
    if (c === "\\") {
      // `\\`(改行) や `\(` 之类は word にしない
      if (/[A-Za-z@]/.test(text[i + 1] ?? "")) {
        WORD_RE.lastIndex = i + 1;
        const m = WORD_RE.exec(text);
        const end = m ? WORD_RE.lastIndex : i + 1;
        toks.push({ t: "word", v: text.slice(i, end), pos: i });
        i = end;
        continue;
      }
      toks.push({ t: "other", v: c, pos: i });
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      WORD_RE.lastIndex = i;
      const m = WORD_RE.exec(text);
      const end = m ? WORD_RE.lastIndex : i + 1;
      toks.push({ t: "word", v: text.slice(i, end), pos: i });
      i = end;
      continue;
    }
    toks.push({ t: "other", v: c, pos: i });
    i++;
  }
  return toks;
}

/** コメントを除去したテキスト（文字列はそのまま）。構造判定の前処理用。 */
export function stripComments(text: string): string {
  let out = "";
  for (const tok of tokenizeLy(text)) {
    if (tok.t === "other") {
      if (tok.v.startsWith("%")) continue; // コメントは落とす
      out += tok.v;
    } else {
      // str / word はそのまま、open/close は波括弧に戻す
      out += tok.t === "open" ? "{" : tok.t === "close" ? "}" : tok.v;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// \score / \midi / \header の構造
// ---------------------------------------------------------------------------

/** 空白のみの `other` トークンを落としたトークン列（構造解析用）。 */
export function significant(toks: Tok[]): Tok[] {
  return toks.filter((t) => !(t.t === "other" && /^\s*$/.test(t.v)));
}

interface Block {
  /** 開き `{` の位置 */
  open: number;
  /** 対応する閉じ `}` の位置（対応が取れない場合は -1） */
  close: number;
  /** ブロック直下に出現した `\midi` の有無 */
  hasMidi: boolean;
}

/**
 * トークン列から `\score { ... }` ブロックを拾う。
 * `\score` の次の `{` がそのスコアの本体（`\score \header {...}` は 2.24 で
 * 構文エラーなので考慮しない）。
 */
export function findScoreBlocks(toks: Tok[]): { blocks: Block[]; scoreCount: number; hasMidi: boolean } {
  const blocks: Block[] = [];
  let scoreCount = 0;
  let hasMidi = false;
  const stack: Block[] = [];
  let pendingScore = false;
  for (const tok of significant(toks)) {
    if (tok.t === "word" && tok.v === "\\score") {
      scoreCount++;
      pendingScore = true;
      continue;
    }
    if (tok.t === "word" && tok.v === "\\midi") {
      hasMidi = true;
      // ブロック直下の \midi だけを「そのスコアの midi」とみなす
      const top = stack[stack.length - 1];
      if (top) top.hasMidi = true;
      continue;
    }
    if (tok.t === "open") {
      const b: Block = { open: tok.pos, close: -1, hasMidi: false };
      if (pendingScore) {
        blocks.push(b);
        pendingScore = false;
      }
      stack.push(b);
      continue;
    }
    if (tok.t === "close") {
      const b = stack.pop();
      if (b) b.close = tok.pos;
      continue;
    }
    pendingScore = false;
  }
  return { blocks, scoreCount, hasMidi };
}

/** コメント/文字列を無視しつつ `\include "..."` の解決先（このファイル基準）を得る。 */
export function findIncludes(text: string): string[] {
  const out: string[] = [];
  const toks = tokenizeLy(text);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok.t !== "word" || tok.v !== "\\include") continue;
    for (let j = i + 1; j < Math.min(i + 4, toks.length); j++) {
      const jt = toks[j];
      if (jt.t === "str") {
        const raw = jt.v.slice(1, -1);
        if (raw) out.push(raw);
        break;
      }
      if (toks[j].t === "word") break; // `\include \var` 形式は対象外
    }
  }
  return out;
}

/**
 * LilyPond 実行時に `ly:parser-parse-string` で `<NAME>/score.ily` を読み込む
 * `\includeScore "NAME"`（CouperinF/common/functions.ily の include-pathname
 * "score" 参照）。テキストの `\include` ではないので通常の include 解決では
 * グラフに載らない。
 *
 * グラフに載せると CharpentierMA / LullyJB / RameauJP / RoyerJNP / CouperinF の
 * オペラが main として見つかるようになるが、それらが依存する `common/includes.ily`
 * は LilyPond 2.24 で `Unbound variable: parser`（2.23 で消えたトップレベルの
 * `parser` 変数を参照）となり compile できない。加えて影響を受ける既存 main が
 * 24 件あり `expected` の数え上げが変わってしまうため、現状は**採用していない**。
 * 2.24 向けに includes.ily を移植できるようになったらここを有効化する。
 */
export function findIncludeScores(text: string): string[] {
  const out: string[] = [];
  const toks = tokenizeLy(text);
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok.t !== "word" || tok.v !== "\\includeScore") continue;
    for (let j = i + 1; j < Math.min(i + 4, toks.length); j++) {
      const jt = toks[j];
      if (jt.t === "str") {
        const raw = jt.v.slice(1, -1);
        if (raw) out.push(`${raw}/score.ily`);
        break;
      }
      if (toks[j].t === "word") break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// header の抽出（\score 内のもの＝楽章名等は除外）
// ---------------------------------------------------------------------------

const HEADER_FIELD_RE = /(^|[^\w\\])([A-Za-z][A-Za-z0-9_]*)\s*=\s*"((?:[^"\\]|\\.)*)"/g;

/**
 * ファイル内の「本体（\score 外）の \header」からフィールドを得る。
 * 戻り値は出現順。score 内の `\header { piece = ... }` は取り込まない。
 */
export function parseHeaderFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  const stack: { open: number; isHeader: boolean; isScore: boolean }[] = [];
  const ranges: [number, number][] = [];
  let pendingHeader = false;
  let pendingScore = false;
  for (const tok of significant(tokenizeLy(text))) {
    if (tok.t === "word" && tok.v === "\\header") {
      pendingHeader = true;
    } else if (tok.t === "word" && tok.v === "\\score") {
      pendingScore = true;
    } else if (tok.t === "open") {
      const isScore = pendingScore;
      // \score 直下の \header（piece 等の楽章名）は本体 header と見なさない
      const isHeader = pendingHeader && !stack.some((b) => b.isScore);
      if (isHeader) ranges.push([tok.pos, -1]);
      stack.push({ open: tok.pos, isHeader, isScore });
      pendingHeader = false;
      pendingScore = false;
    } else if (tok.t === "close") {
      const b = stack.pop();
      if (b?.isHeader && ranges.length && ranges[ranges.length - 1][1] === -1) {
        ranges[ranges.length - 1][1] = tok.pos;
      }
      pendingHeader = false;
      pendingScore = false;
    } else {
      pendingHeader = false;
      pendingScore = false;
    }
  }
  // \header の範囲が確定しない 2 つのケースに対応する。
  //
  // 1. 閉じ `}` が取りこぼされる: ファイル内の引用符の数が奇数だと tokenizer が
  //    `}` まで文字列として飲み込む（実測: RossiniG/Mutopia-Header.ly の
  //    maintainerEmail に閉じ引用符が無い）。→ ファイル末尾までを header 本体とみなす。
  // 2. \header ブロックが 1 つも無い: header.ly のような「\header の中身だけを
  //    書き出してある」ファイル（BWV1042 等）。key = "value" が素のトップレベルに
  //    並んでいるので、ブロックが無かった場合だけ全体を対象にする。
  if (ranges.length === 0) ranges.push([-1, text.length]);
  for (const [open, close] of ranges) {
    const end = close < 0 ? text.length : close;
    const body = open < 0 ? text : text.slice(open + 1, end);
    HEADER_FIELD_RE.lastIndex = 0;
    for (const m of body.matchAll(HEADER_FIELD_RE)) {
      const key = m[2];
      const val = m[3].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      if (!fields.has(key)) fields.set(key, val);
    }
  }
  return fields;
}

/** header フィールドを値の空白 trim して返す（無いキーは undefined）。 */
export function field(fields: Map<string, string>, key: string): string | undefined {
  const v = fields.get(key);
  if (v === undefined) return undefined;
  const t = v.trim();
  return t;
}

// ---------------------------------------------------------------------------
// \midi { } の注入
// ---------------------------------------------------------------------------

/**
 * `\midi` を持たない `\score { ... }` の直後に `\midi { } ` を挿入する。
 * （`\score { \midi { } << music >> }` は 2.24 で動作することを確認済み。
 *   既に \midi があるブロックには挿入しない。挿入は冪等で、2回呼んでも変化なし。）
 */
export function injectMidi(text: string): { text: string; injected: number } {
  const toks = tokenizeLy(text);
  const { blocks } = findScoreBlocks(toks);
  const targets = blocks.filter((b) => b.close > b.open && !b.hasMidi);
  if (targets.length === 0) return { text, injected: 0 };
  let out = "";
  let last = 0;
  for (const b of targets) {
    out += text.slice(last, b.open + 1);
    out += " \\midi { } ";
    last = b.open + 1;
  }
  out += text.slice(last);
  return { text: out, injected: targets.length };
}

/** ファイル全体（コメント除く）の `\score` / `\midi` 個数。 */
export function scoreStats(text: string): { scoreCount: number; hasMidi: boolean } {
  return findScoreBlocks(tokenizeLy(text));
}

// ---------------------------------------------------------------------------
// \book { ... } の平坦化
// ---------------------------------------------------------------------------

/**
 * トップレベルの `\book { ... }` の波括弧を外して中身だけ残す。
 *
 * LilyPond は「本」ごとに出力ベース名を決める:
 *   1 本目 = `<base>`、2 本目 = `<base>-1`、3 本目 = `<base>-2` ...
 * そして本の中の各 `\score` は `<bookbase>.midi`, `<bookbase>-1.midi`, ...
 * となる。つまり 2 本目は `<base>-1.midi` から書き始めて、1 本目の 2 曲目の
 * `<base>-1.midi` を**上書きする**（実測: 2 本 × 各 2 曲で m.midi / m-1.midi /
 * m-1-1.midi の 3 ファイルしか出ず、m-1.midi が本2のもので上書きされる）。
 * 14-canons-bwv-1087（2 本 × 14 曲）は 28 曲のつもりが 14 ファイルになる。
 *
 * \book は単なるグルーピングなので外して全部トップレベルの \score にすれば、
 * 連番が衝突せず全曲を連結できる。`\bookpart` は外さない（ベース名を変えない）。
 */
export function unwrapBooks(text: string): { text: string; unwrapped: number } {
  const toks = significant(tokenizeLy(text));
  const remove = new Set<number>(); // 削除するトークンのインデックス
  const stack: number[] = []; // 対応する `{` のトークンインデックス
  let pendingBook = -1; // 直前に見た `\book` トークンのインデックス（無ければ -1）
  let unwrapped = 0;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok.t === "word" && tok.v === "\\book") {
      pendingBook = i;
      continue;
    }
    if (tok.t === "open") {
      if (pendingBook >= 0 && stack.length === 0) {
        // `\book` の語そのものも消す。消さないと `\book \score {...}` になって
        // LilyPond が `syntax error, unexpected \score, expecting '{'` を出す。
        remove.add(pendingBook);
        remove.add(i);
        unwrapped++;
      }
      stack.push(i);
      pendingBook = -1;
      continue;
    }
    if (tok.t === "close") {
      const oi = stack.pop();
      if (oi !== undefined && remove.has(oi)) remove.add(i);
      pendingBook = -1;
      continue;
    }
    pendingBook = -1;
  }
  if (remove.size === 0) return { text, unwrapped: 0 };
  let out = text;
  const spans = [...remove]
    .map((i) => {
      const tok = toks[i];
      // open/close は1文字、word は `\book` 全体を消す
      return [tok.pos, tok.pos + (tok.t === "open" || tok.t === "close" ? 1 : tok.v.length)] as const;
    })
    .sort((a, b) => b[0] - a[0]);
  for (const [s, e] of spans) out = out.slice(0, s) + out.slice(e);
  return { text: out, unwrapped };
}

// ---------------------------------------------------------------------------
// ファイル走査と include グラフ
// ---------------------------------------------------------------------------

/** ftp 配下を（シンボリックリンクを辿らずに）走査して ly 系ファイルの相対パスを返す。 */
export async function walkLyFiles(root: string = FTP_ROOT): Promise<string[]> {
  const out: string[] = [];
  async function rec(dir: string, depth: number): Promise<void> {
    if (depth > 16) return;
    let entries: Deno.DirEntry[];
    try {
      entries = await Array.fromAsync(Deno.readDir(dir));
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymlink) continue; // Haydn op76-n2..n6 の symlink は辿らない
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) await rec(p, depth + 1);
      // .lyp も LilyPond のインクルードファイル（RossiniG/MehulEN/MozartWA が使用）。
      // 省くと 68 main が `cannot find file: Fonctions.lyp` で全滅する（実測）。
      else if (e.isFile && /\.(ly|ily|lyi|lyp)$/.test(e.name)) out.push(p);
    }
  }
  await rec(root, 0);
  out.sort();
  return out;
}

export interface LyGraph {
  files: Set<string>; // ftp 相対パス
  includesOf: Map<string, string[]>;
  includedBy: Map<string, string[]>;
  /** コメント除去済みテキスト */
  text: Map<string, string>;
}

export async function buildGraph(files: string[]): Promise<LyGraph> {
  const files_ = new Set(files);
  const includesOf = new Map<string, string[]>();
  const includedBy = new Map<string, string[]>();
  const text = new Map<string, string>();
  for (const f of files) {
    const raw = await Deno.readTextFile(f);
    const clean = stripComments(raw);
    text.set(f, clean);
    const dir = f.slice(0, f.lastIndexOf("/") + 1);
    const inc: string[] = [];
    for (const target of findIncludes(clean)) {
      const abs = dir + target; // 相対レイアウトを保つため正規化しない（.. を含んでもOK）
      inc.push(abs);
      if (!includedBy.has(abs)) includedBy.set(abs, []);
      includedBy.get(abs)!.push(f);
    }
    includesOf.set(f, inc);
  }
  return { files: files_, includesOf, includedBy, text };
}

export interface MainInfo {
  /** ftp 相対パス（例: MozartWA/KV130/k130/k130-lys/k130-score.ly） */
  rel: string;
  /** repo 相対パス */
  path: string;
  /** main + 到達できる include 全体（ftp 相対パス、正規化済み） */
  closure: string[];
}

function normalizeRel(p: string): string {
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function closureOf(g: LyGraph, main: string): string[] {
  const seen = new Set<string>();
  const stack = [main];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const t of g.includesOf.get(f) ?? []) {
      if (g.files.has(t) && !seen.has(t)) stack.push(t);
    }
  }
  return [...seen].map(normalizeRel).sort();
}

/**
 * main（=誰にも include されない .ly）のうち、closure に `\score` を持つもの。
 * 同名衝突を避けるため rel は ftp 相対パスで一意。
 */
export async function discoverMains(g: LyGraph): Promise<MainInfo[]> {
  const mains: MainInfo[] = [];
  for (const f of [...g.files].sort()) {
    if (!f.endsWith(".ly")) continue;
    if (g.includedBy.has(f)) continue; // 他から include されている = 部品
    const cl = closureOf(g, f);
    let hasScore = false;
    for (const c of cl) {
      if (scoreStats(g.text.get(c) ?? "").scoreCount > 0) {
        hasScore = true;
        break;
      }
    }
    if (!hasScore) continue;
    // rel は FTP_ROOT 相対（ツリー・出力パス双方でそのまま使える）。
    // path / closure は repo 相対のフルパスのまま。
    const rel = normalizeRel(f).slice(FTP_ROOT.length + 1);
    mains.push({ rel, path: f, closure: cl });
  }
  return mains;
}

/**
 * main の closure にある `\score` の総数。**include の重数を考慮する**。
 *
 * LilyPond の `\include` は実質的なテキスト展開なので、同じファイルを複数回
 * include すればその回数だけ `\score` が実行される。closureOf は集合なので
 * 去重してしまい、実際の出力数を過小に数えてしまう
 * （実測: BWV1055 の part-keyboard は common/parts-keyboard-staff.ily を
 * 3 つの \bookpart で 3 回 include し、実際 3 ファイル出るのに期待値は 1）。
 */
export function countScoresDeep(g: LyGraph, main: string, limit = 200000): number {
  let total = 0;
  let visited = 0;
  const stack: { f: string; depth: number }[] = [{ f: main, depth: 0 }];
  while (stack.length) {
    if (++visited > limit) break;
    const { f, depth } = stack.pop()!;
    total += scoreStats(g.text.get(f) ?? "").scoreCount;
    if (depth >= 24) continue;
    for (const x of g.includesOf.get(f) ?? []) {
      if (g.files.has(x)) stack.push({ f: x, depth: depth + 1 });
    }
  }
  return total;
}

/** closure のテキストを main から近い順に連結（header 抽出用）。 */
export function closureTexts(g: LyGraph, main: MainInfo): { rel: string; text: string }[] {
  const out: { rel: string; text: string }[] = [];
  const seen = new Set<string>();
  const queue = [main.path];
  while (queue.length) {
    const f = queue.shift()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const t = g.text.get(f);
    if (t !== undefined) out.push({ rel: normalizeRel(f), text: t });
    for (const x of g.includesOf.get(f) ?? []) if (g.files.has(x) && !seen.has(x)) queue.push(x);
  }
  return out;
}
