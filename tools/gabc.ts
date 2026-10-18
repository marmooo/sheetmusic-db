/** gabc.ts — gabc（グレゴリオ聖歌の記譜言語）のパーサと MusicXML / SMF 生成器。
 *
 *   対象:      GregoBase コーパス（https://github.com/bacor/gregobasecorpus）の
 *              gabc ファイル。gregorio 本体には依存せず、このモジュールだけで
 *              音高・音価・反復区切り・歌詞を取り出す。
 *
 *   音高モデル（gregorio v6.0.0 の src/gabc/gabc-notes-determination.l と
 *   src/struct.h で確認、コーパスのフラット字調査で実証）:
 *     - 字母は「譜表上の位置（diatonic step）」であって絶対音名ではない。
 *       a=3, b=4, … n=16, p=17（o は oriscus 記号なので字母に使わない）。
 *       4 線譜の線は位置 6, 8, 10, 12（下から。字母 d, f, h, j が線上）。
 *     - クリスム記号 `[cf]N` は C クリスム＝N 線目に ド (C4)、
 *       F クリスム＝N 線に ファ (F3)。MusicXML のクリスム解釈と一致する。
 *     - gabc にはオクターブ記号が無い。`'` は上昇エピセーマ、`,` は区切り線、
 *       `.` はプンクトゥム・モラ（2 倍音価）。
 *     - 変化字は「位置」をキーに持続（x = 変ト音、y = 原音に復する。
 *       クリスム `cb4` のようなフラット付きクリスムは B の位置に初期フラット）。
 *
 *   MusicXML: divisions=4（四分音符=4）。音符はすべて四分音符、モラは二分。
 *   SMF:      同じ音価モデルで直接書く（テンポ 120BPM、Choir Aahs）。
 */

/* ------------------------------- トークン ------------------------------- */

export interface GabcClef {
  k: "clef";
  letter: "c" | "f";
  /** 1..5。4 線譜なら 1..4 が実用。 */
  line: number;
  /** `[cf]bN`＝クリスム自体に B のフラットが付く（初期キーに1フラット）。 */
  flat: boolean;
}

export interface GabcNote {
  k: "note";
  /** 譜表位置（a=3 .. p=17）。 */
  pos: number;
  /** `.` プンクトゥム・モラ＝音価 2 倍。 */
  mora: boolean;
  /** この音符に付いた変化字（x/X=フラット、y/Y=ナチュラル、#=シャープ）。 */
  alt?: "flat" | "natural" | "sharp";
}

export type GabcBarKind =
  | "minima" // ,   divisio minima（点線）
  | "minor" // ;   divisio minor（1本線）
  | "major" // :   divisio maior（2本線＝句点）
  | "final"; // ::  divisio finalis（細+太＝終止）

export interface GabcBar {
  k: "bar";
  kind: GabcBarKind;
}

export interface GabcLyric {
  k: "lyric";
  text: string;
}

export type GabcToken = GabcClef | GabcNote | GabcBar | GabcLyric;

export interface Chant {
  headers: Record<string, string>;
  tokens: GabcToken[];
  /** パーサが対応できなかった文字（検証用。多くても MusicXML は作れる）。 */
  warnings: string[];
}

/** 字母 → 譜表位置（o は oriscus 記号なので字母に使われない）。 */
const LETTERS = "abcdefghijklmnp";

/** 位置 → MusicXML step。index は C4=0 起点の diatonic index の下 3bit 分。 */
const STEPS = "CDEFGAB";
/** C,D,E,F,G,A,B の半音数。 */
const SEMI = [0, 2, 4, 5, 7, 9, 11];

/** 位置（a=3..p=17）を d/f/h/j… が線上に来る位置として返す。 */
function posOf(letter: string): number {
  const i = LETTERS.indexOf(letter.toLowerCase());
  return i < 0 ? -1 : i + 3;
}

/* ------------------------------- パーサ ------------------------------- */

/** ヘッダ行 `key:value;` を読み込む。値の中の `;`（例: CC0 の URL）は
 *  角括弧の内側なので区切りにしない。 */
function parseHeaderLine(line: string): [string, string] | null {
  const c = line.indexOf(":");
  if (c < 0) return null;
  const key = line.slice(0, c).trim().toLowerCase();
  let value = line.slice(c + 1);
  let depth = 0;
  let end = -1;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "<") depth++;
    else if (ch === ">") depth = Math.max(0, depth - 1);
    else if (ch === ";" && depth === 0) {
      end = i;
      break;
    }
  }
  if (end >= 0) value = value.slice(0, end);
  return [key, value.trim()];
}

/** タグ `<i>` `<sp>V/</sp>` などを取り除いて中身だけ残す。 */
function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, "");
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** 歌詞テキストの正規化。記号だけの行（`*` のアステリスクなど）は空にする。 */
function cleanLyric(raw: string): string {
  const text = decodeEntities(stripTags(raw)).replace(/[\s ]+/g, " ").trim();
  // 字母か数字が1つも無ければ歌詞として載せない（区切り記号の `*` など）。
  if (!/[0-9A-Za-zÀ-ɏḀ-ỿ]/.test(text)) return "";
  return text;
}

/** ノート列（括弧の中身）をトークン化する。
 *
 *  gabc の語彙は gregorio の gabc-notes-determination.l に準拠。音価は
 *  「通常=四分・モラ=2倍」だけを採用し、エピセーマ・クイルスマ・リクエス
 *  チェンティアなどの字形記号は音価に影響しないので読み飛ばす。 */
function parseNoteStream(src: string, warnings: string[]): GabcToken[] {
  const out: GabcToken[] = [];
  let lastNote: GabcNote | null = null;
  let i = 0;
  const n = src.length;

  const isLetter = (ch: string) => ch >= "a" && ch <= "p" && ch !== "o" ||
    ch >= "A" && ch <= "P" && ch !== "O";

  while (i < n) {
    const ch = src[i];

    // 空白類（間隔記号を含む）。!/ と !␣ は幅の無いノンブレーク間隔。
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "/") {
      i++;
      continue;
    }
    if (ch === "%") {
      // コメント（行末まで）
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "\\") {
      i++; // グリフ間隔
      continue;
    }
    if (ch === "!") {
      // !/0 !/! !␣ は間隔、!/字母 は幅の無い間隔＋音符、其它は読み飛ばし。
      const nx = src[i + 1];
      if (nx === "/") i += src[i + 2] === "0" || src[i + 2] === "!" ? 3 : 2;
      else if (nx === " ") i += 2;
      else if (isLetter(nx) || nx === "-" || nx === "@") i++; // 音符は下段で処理
      else i++;
      continue;
    }
    if (ch === "[") {
      // 指示子 [oll:1] [nv:...] [ob:1{] [cs:...] など。内容は読み捨てる。
      // [[ ]] はチャントの括弧開始/終了。
      if (src[i + 1] === "[") {
        i += 2;
        continue;
      }
      let j = i + 1;
      while (j < n && src[j] !== "]") j++;
      i = j + 1;
      continue;
    }
    if (ch === "]") {
      if (src[i + 1] === "]") i += 2;
      else i++;
      continue;
    }
    if (ch === "{" || ch === "}") {
      i++;
      continue;
    }
    if (ch === "@") {
      // @[... は自動連結、@字母 は融合音、@クリスム は副次クリスム。
      const nx = src[i + 1];
      if (nx === "[") {
        let j = i + 2;
        while (j < n && src[j] !== "]") j++;
        i = j + 1;
        continue;
      }
      if (nx === "c" || nx === "f") {
        const m = src.slice(i + 1).match(/^[cf]b?([1-5])/);
        if (m) {
          out.push({
            k: "clef",
            letter: m[0][0] as "c" | "f",
            line: +m[1],
            flat: m[0].includes("b"),
          });
          i += 1 + m[0].length;
          continue;
        }
      }
      i++; // @字母 の融合音は下段の字母処理へ
      continue;
    }

    // クリスム（c4, cb4, f3, fb3 …）。字母 c/f + b? + 線番号。
    if (ch === "c" || ch === "f") {
      const m = src.slice(i).match(/^[cf]b?([1-5])/);
      if (m) {
        out.push({
          k: "clef",
          letter: m[0][0] as "c" | "f",
          line: +m[1],
          flat: m[0].includes("b"),
        });
        i += m[0].length;
        continue;
      }
    }

    // 区切り線。:: を : より先に見る。
    if (ch === ":") {
      if (src[i + 1] === ":") {
        out.push({ k: "bar", kind: "final" });
        i += 2;
      } else if (src[i + 1] === "?") {
        out.push({ k: "bar", kind: "major" });
        i += 2;
      } else {
        out.push({ k: "bar", kind: "major" });
        i++;
        if (/[1-8]/.test(src[i] ?? "")) i++; // ドミニカノ区切りの連番
      }
      continue;
    }
    if (ch === ";") {
      out.push({ k: "bar", kind: "minor" });
      i++;
      if (/[1-8]/.test(src[i] ?? "")) i++;
      continue;
    }
    if (ch === ",") {
      // `,1`-`,8` はドミニカノ区切り（点付き minor 相当）。
      if (/[1-8]/.test(src[i + 1] ?? "")) {
        out.push({ k: "bar", kind: "minor" });
        i += 2;
        continue;
      }
      out.push({ k: "bar", kind: "minima" });
      i++;
      if (src[i] === "0" || src[i] === "?") i++;
      continue;
    }
    if (ch === "`" || ch === "^") {
      out.push({ k: "bar", kind: "minima" });
      i++;
      if (src[i] === "0" || src[i] === "?") i++;
      continue;
    }

    // z（改行）/ z0（クストス）/ 字母+`手動クストス`。
    if (ch === "z" || ch === "Z") {
      i++;
      if (src[i] === "0" || src[i] === "+" || src[i] === "-") i++;
      continue;
    }

    // 音符本体。前置き -（initio debilis）/ @（融合）は音価に影響しない。
    let p = i;
    let prefix = false;
    if (src[p] === "-" || src[p] === "@") {
      prefix = true;
      p++;
    }
    if (isLetter(src[p] ?? "")) {
      const letter = src[p]!;
      const upper = letter >= "A";
      const pos = posOf(letter);
      p++;
      // 大文字（punctum inclinatum）は向きを表す数字を伴うことがある。
      if (upper && /[012]/.test(src[p] ?? "")) p++;
      // 手動クストス（字母+`+`）＝次行の先頭音のヒント。読み捨てる。
      if (src[p] === "+") {
        i = p + 1;
        continue;
      }
      const note: GabcNote = { k: "note", pos, mora: false };
      // vv/vvv（ビビルガ/トリビルガ）・ss/sss（ディストロファ/トリストロファ）は
      // gregorio が同音高の音符を2/3 個として扱う（dump で音高が繰り返される）。
      let repeat = 1;
      // 音価・字形・変化字の後置き記号を吸い尽くす。
      for (;;) {
        const c2 = src[p];
        if (c2 === undefined) break;
        switch (c2) {
          case "'":
            p++;
            if (/[01]/.test(src[p] ?? "")) p++;
            continue;
          case ".": {
            p++;
            if (/[01]/.test(src[p] ?? "")) p++;
            note.mora = true;
            continue;
          }
          case "~":
          case ">":
          case "<":
            p++;
            continue;
          case "_": {
            p++;
            while (/[0-5]/.test(src[p] ?? "")) p++;
            continue;
          }
          case "x":
            p++;
            if (src[p] === "?") p++;
            note.alt = "flat";
            continue;
          case "X":
            p++;
            note.alt = "flat";
            continue;
          case "y":
            p++;
            if (src[p] === "?") p++;
            note.alt = "natural";
            continue;
          case "Y":
            p++;
            note.alt = "natural";
            continue;
          case "#":
            p++;
            if (src[p] === "#" || src[p] === "?") p++;
            note.alt = "sharp";
            continue;
          case "v":
          case "V":
          case "s": {
            // virga / virga reversa / stropha。vv, sss … の繰り返し数だけ
            // 同音高の音符を増やす（s の場合は `<>` の液体音も続く）。
            let cnt = 0;
            while (src[p] === "v" || src[p] === "V" || src[p] === "s") {
              if (src[p] === c2) cnt++;
              p++;
            }
            repeat = Math.max(repeat, Math.min(cnt, 3));
            if (c2 === "s" && (src[p] === "<" || src[p] === ">")) p++;
            continue;
          }
          case "w":
          case "W":
          case "q":
          case "=":
          case "R":
          case "o":
          case "O":
            p++;
            if (/[012]/.test(src[p] ?? "")) p++;
            continue;
          case "r":
            p++;
            if (/[0-8]/.test(src[p] ?? "")) p++;
            continue;
          default:
            break;
        }
        break;
      }
      // vv などの反復は同音高の音符を複数 emit（モラ・変化字は最後の音に付く）。
      for (let ri = 0; ri < repeat; ri++) {
        const copy: GabcNote = ri === repeat - 1
          ? note
          : { k: "note", pos, mora: false };
        out.push(copy);
        lastNote = copy;
      }
      i = p;
      continue;
    }

    if (prefix) {
      i++;
      continue;
    }

    // これ以外の 1 文字（`'` `_` `.` `~` `>` `<` `x` `y` `=` `r` …）は
    // 直前の音符への追加指定。音価・音高に効くのはモラと変化字だけ。
    if (ch === ".") {
      if (lastNote) lastNote.mora = true;
    } else if (ch === "x" || ch === "X") {
      if (lastNote) lastNote.alt = "flat";
    } else if (ch === "y" || ch === "Y") {
      if (lastNote) lastNote.alt = "natural";
    } else if (ch === "#") {
      if (lastNote) lastNote.alt = "sharp";
    } else if ("'`~><qrR=ovVswWO_0123456789?".includes(ch)) {
      // 字形・エピセーマ・間隔の修飾数字など（音価に影響しない）
    } else {
      warnings.push(`未対応の文字: ${JSON.stringify(ch)}`);
    }
    i++;
  }
  return out;
}

/** gabc ファイル全体（ヘッダ＋本体）をパースする。 */
export function parseGabc(src: string): Chant {
  const warnings: string[] = [];
  const headers: Record<string, string> = {};

  // ヘッダは `%%` 行（あるいは `%%` で始まる行）まで。
  let bodyStart = -1;
  let pos = 0;
  while (pos <= src.length) {
    const nl = src.indexOf("\n", pos);
    const line = src.slice(pos, nl < 0 ? src.length : nl);
    const t = line.trim();
    if (t.startsWith("%%")) {
      bodyStart = nl < 0 ? src.length : nl + 1;
      break;
    }
    if (t.startsWith("%")) {
      // コメント行
    } else if (t) {
      const kv = parseHeaderLine(t);
      if (kv) headers[kv[0]] = kv[1];
      else warnings.push(`ヘッダを解釈できない行: ${t.slice(0, 40)}`);
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  const body = bodyStart < 0 ? "" : src.slice(bodyStart);

  // 本体: 括弧外＝歌詞、括弧内＝ノート列。交互に現れる。
  const tokens: GabcToken[] = [];
  let i = 0;
  const n = body.length;
  while (i < n) {
    if (body[i] === "(") {
      let j = i + 1;
      while (j < n && body[j] !== ")") j++;
      tokens.push(...parseNoteStream(body.slice(i + 1, j), warnings));
      i = j + 1;
      continue;
    }
    if (body[i] === "%") {
      while (i < n && body[i] !== "\n") i++;
      continue;
    }
    let j = i;
    while (j < n && body[j] !== "(" && body[j] !== "%") {
      // verbatim タグ領域 <v>…</v> は歌詞テキスト。中の丸括弧は
      // ノート列の開始ではないので領域ごと読み飛ばす。スタイル系タグ
      // （<i> <sp> <eu> …）は中身が通常の歌詞なのでタグ自身だけ避ける。
      if (body[j] === "<") {
        const m = body.slice(j, j + 64).match(/^<\/?([a-zA-Z][a-zA-Z0-9]*)>/);
        if (m) {
          if (m[0][1] !== "/" && m[1] === "v") {
            const close = body.indexOf("</v>", j + m[0].length);
            j = close < 0 ? j + m[0].length : close + 4;
          } else {
            j += m[0].length;
          }
          continue;
        }
      }
      j++;
    }
    const text = cleanLyric(body.slice(i, j));
    if (text) tokens.push({ k: "lyric", text });
    i = j;
  }
  return { headers, tokens, warnings };
}

/* ------------------------- 位置 → 絶対音高 ------------------------- */

/** クリスムの線位置（a=3 起点の譜表位置）。 */
export function linePos(clef: { letter: "c" | "f"; line: number }): number {
  return 6 + 2 * (clef.line - 1);
}

/** 位置 → C4=0 起点の diatonic index。
 *  C クリスムの線＝C4 (0)、F クリスムの線＝F3 (-4)。 */
export function absIndex(pos: number, clef: { letter: "c" | "f"; line: number }): number {
  const lp = linePos(clef);
  return clef.letter === "c" ? pos - lp : pos - lp - 4;
}

/** diatonic index → MusicXML の step / octave。 */
export function stepOctave(abs: number): { step: string; octave: number } {
  const idx = ((abs % 7) + 7) % 7;
  return { step: STEPS[idx], octave: 4 + Math.floor(abs / 7) };
}

/** diatonic index → MIDI 音高番号（C4 = 60）。フラットなら 1 下げる。 */
export function midiPitch(abs: number, alt: -1 | 0 | 1): number {
  const idx = ((abs % 7) + 7) % 7;
  return 60 + 12 * Math.floor(abs / 7) + SEMI[idx] + alt;
}

/** フラット付きクリスムの初期フラットが置かれる位置。 */
export function initialFlatPos(clef: { letter: "c" | "f"; line: number }): number {
  const lp = linePos(clef);
  return clef.letter === "c" ? lp - 1 : lp + 3;
}

/* --------------------------- 音楽モデル化 --------------------------- */

export interface ResolvedNote {
  /** MusicXML step/octave（表示位置。フラットは step に含めない）。 */
  step: string;
  octave: number;
  /** sounding pitch（MIDI 音高番号）。 */
  midi: number;
  /** `<alter>`（0 は省略）。 */
  alter: number;
  /** 変化字の状態が切り替わった直後の音（ナチュラル復帰の検出用）。 */
  transition: "flat" | "natural" | "sharp" | null;
  /** 四分音符=4（divisions）。モラは 8。 */
  duration: number;
  lyric: string;
}

export interface Resolved {
  notes: ResolvedNote[];
  /** 各ノートが属する（後の）区切りの種類までの中間区切り情報は不要。
   *  ここではレイアウトのためにノート列と区切り位置を並べて返す。 */
  sequence: Array<{ note: number } | { bar: GabcBarKind } | { clef: GabcClef }>;
}

/** トークン列を「変化字の持続」を織り込んで実音化する。 */
export function resolve(tokens: GabcToken[]): Resolved {
  const notes: ResolvedNote[] = [];
  const sequence: Resolved["sequence"] = [];
  const altState = new Map<number, "flat" | "natural" | "sharp">();
  let clef: GabcClef | null = null;
  let pendingLyric = "";

  for (const t of tokens) {
    if (t.k === "lyric") {
      pendingLyric = pendingLyric ? `${pendingLyric} ${t.text}` : t.text;
      continue;
    }
    if (t.k === "clef") {
      clef = t;
      // `cb4` のようなフラット付きクリスムは B の位置に初期フラットを置く。
      if (t.flat) altState.set(initialFlatPos(t), "flat");
      sequence.push({ clef: t });
      continue;
    }
    if (t.k === "bar") {
      sequence.push({ bar: t.kind });
      continue;
    }
    // note
    if (!clef) {
      // クリスムが無いファイルは c4 扱い（コーパスに該当なし想定の保険）。
      clef = { k: "clef", letter: "c", line: 4, flat: false };
      sequence.push({ clef });
    }
    let transition: ResolvedNote["transition"] = null;
    if (t.alt && altState.get(t.pos) !== t.alt) {
      altState.set(t.pos, t.alt);
      transition = t.alt;
    }
    const state = altState.get(t.pos);
    const alt = state === "flat" ? -1 : state === "sharp" ? 1 : 0;
    const abs = absIndex(t.pos, clef);
    const { step, octave } = stepOctave(abs);
    const idx = ((abs % 7) + 7) % 7;
    const naturalMidi = 60 + 12 * Math.floor(abs / 7) + SEMI[idx];
    notes.push({
      step,
      octave,
      midi: naturalMidi + alt,
      alter: alt,
      transition,
      duration: t.mora ? 8 : 4,
      lyric: pendingLyric,
    });
    pendingLyric = "";
    sequence.push({ note: notes.length - 1 });
  }
  return { notes, sequence };
}

/* ------------------------------ MusicXML ------------------------------ */

export type MeterMode = "P" | "F" | "C" | "D";

export interface ChantXmlOptions {
  /** P=句単位の可変拍子 / F=4/4 固定 / C=senza-misura / D=拍子指定なし。 */
  mode: MeterMode;
  title?: string;
}

const XML_DECL = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n`;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface Measure {
  /** 小節の内容（XML 断片）。 */
  items: string[];
  /** この小節の四分音符数。 */
  quarters: number;
  /** 右端の小節線スタイル（句点=light-light、終止=light-heavy）。 */
  rightBar: string | null;
  /** この小節で発行する拍子（P モード＝前の小節から変化したときだけ）。 */
  timeBeats: number | null;
  /** この小節先頭で発行するクリスム（クリスム変更時）。 */
  clef: GabcClef | null;
}

/** 左端小節線の XML（`location="left"`）。 */
function leftBar(style: string): string {
  return `<barline location="left"><bar-style>${style}</bar-style></barline>`;
}

const BAR_STYLE: Record<GabcBarKind, string> = {
  // verovio は bar-style "light" 非対応なので単線は "regular" で書く。
  minima: "dotted",
  minor: "regular",
  major: "light-light",
  final: "light-heavy",
};

function restXml(duration: number): string {
  // duration（divisions、四分=4）を whole/half/quarter/eighth の休符に分解する。
  let left = duration;
  const parts: string[] = [];
  for (const [d, type] of [[16, "whole"], [8, "half"], [4, "quarter"], [1, "eighth"]] as const) {
    while (left >= d) {
      parts.push(`<note><rest/><note-type>${type}</note-type><duration>${d}</duration><voice>1</voice></note>`);
      left -= d;
    }
  }
  return parts.join("");
}

function noteXml(r: ResolvedNote, acc: string | null): string {
  const alter = r.alter ? `<alter>${r.alter}</alter>` : "";
  const type = r.duration === 8 ? "half" : "quarter";
  const lyric = r.lyric
    ? `<lyric number="1"><text>${esc(r.lyric)}</text></lyric>`
    : "";
  return `<note><pitch><step>${r.step}</step>${alter}<octave>${r.octave}</octave></pitch>` +
    `<duration>${r.duration}</duration><voice>1</voice><note-type>${type}</note-type>` +
    (acc ? `<accidental>${acc}</accidental>` : "") + lyric + `</note>`;
}

/** トークン列を MusicXML (partwise) に変換する。
 *
 *  レイアウト規則:
 *    - 句点（`:` divisio maior）と終止（`::`）で小節を割る（P/C/D モード）。
 *      F モードは 4/4 固定で、句点でも割り、余りは休符で埋める。
 *    - クリスム変更は MusicXML 上 `<attributes>` が小節先頭に必要なので、
 *      そこで小節を割る。
 *    - accidental は「同じ表示位置（step+octave）で小節内に既に出していない
 *      ＋変化状態が有効」のときだけ書く（MusicXML の小節内持続規則に従う）。
 *      ナチュラル復帰は状態遷移の直後だけ書く。 */
export function chantToMusicXml(chant: Chant, opts: ChantXmlOptions): string {
  const { notes, sequence } = resolve(chant.tokens);
  if (notes.length === 0) throw new Error("音符が無い gabc");

  const mode = opts.mode;
  const measures: Measure[] = [];
  let cur: Measure = {
    items: [],
    quarters: 0,
    rightBar: null,
    timeBeats: null,
    clef: null,
  };
  measures.push(cur);
  /** 小節内で既に書いた accidental（位置キー → alt）。 */
  let accInMeasure = new Map<string, number>();

  const newMeasure = () => {
    cur = { items: [], quarters: 0, rightBar: null, timeBeats: null, clef: null };
    measures.push(cur);
    accInMeasure = new Map();
  };

  // F モードの 4/4 埋め（句点で割ったときの余り。休符＝句点での呼吸）。
  // 単位は divisions（四分音符=4）なので 4/4 = 16。
  const padRest = () => {
    const rest = 16 - cur.quarters;
    if (rest > 0) {
      cur.items.push(restXml(rest));
      cur.quarters += rest;
    }
  };

  const closeMeasure = (rightBar: string | null) => {
    if (mode === "F") padRest();
    cur.rightBar = rightBar;
    newMeasure();
  };

  for (const ev of sequence) {
    if ("clef" in ev) {
      // クリスム変更は小節先頭に来る必要があるので、ここで小節を割る。
      if (cur.quarters > 0) closeMeasure(null);
      cur.clef = ev.clef;
      continue;
    }
    if ("bar" in ev) {
      if (ev.bar === "major" || ev.bar === "final") {
        const style = ev.bar === "final" ? "light-heavy" : "light-light";
        if (cur.quarters === 0 && cur.items.length === 0 && measures.length > 1) {
          // F モード等で直前で小節が既に閉じていた場合は前の小節の右端を更新。
          const prevM = measures[measures.length - 2];
          if (!prevM.rightBar || ev.bar === "final") prevM.rightBar = style;
        } else {
          closeMeasure(style);
        }
      } else {
        // 小節内の区切り線は次の音の左に置く。
        cur.items.push(leftBar(BAR_STYLE[ev.bar]));
      }
      continue;
    }
    // note
    const r = notes[ev.note];
    const key = `${r.step}${r.octave}`;
    let acc: string | null = null;
    if (r.transition === "natural") acc = "natural";
    if (r.alter !== 0 && accInMeasure.get(key) !== r.alter) {
      acc = r.alter === -1 ? "flat" : "sharp";
    }
    accInMeasure.set(key, r.alter);
    // F モード: 4/4 (16 divisions) を超えるようなら先に小節を閉じる（モラは分割しない）。
    if (mode === "F" && cur.quarters + r.duration > 16) closeMeasure(null);
    cur.items.push(noteXml(r, acc));
    cur.quarters += r.duration;
    if (mode === "F" && cur.quarters >= 16) closeMeasure(null);
  }
  // 最終小節
  if (cur.quarters === 0 && cur.items.length === 0) measures.pop();
  if (measures.length === 0) measures.push(cur);
  const last = measures[measures.length - 1];
  if (!last.rightBar) last.rightBar = "light-heavy";

  // P モードの拍子表示: 小節の四分音符数（divisions÷4）。変化したときだけ発行。
  if (mode === "P") {
    let prev = -1;
    for (const m of measures) {
      const beats = Math.max(1, Math.round(m.quarters / 4));
      m.timeBeats = beats === prev ? null : beats;
      prev = beats;
    }
  }

  // ---- 実際の XML 組み立て ----
  const title = opts.title ?? chant.headers["name"] ?? "";
  const out: string[] = [];
  out.push(XML_DECL);
  out.push(`<score-partwise version="3.1">`);
  out.push(`<work>${title ? `<work-title>${esc(title)}</work-title>` : ""}</work>`);
  out.push(
    `<part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>`,
  );
  out.push(`<part id="P1">`);
  measures.forEach((m, mi) => {
    out.push(`<measure number="${mi + 1}">`);
    const attrs: string[] = [];
    if (mi === 0) {
      attrs.push(`<divisions>4</divisions>`);
      attrs.push(`<key><fifths>0</fifths></key>`);
    }
    if (mi === 0 || (mode === "P" && m.timeBeats !== null)) {
      const t = mode === "P" ? `<beats>${m.timeBeats ?? 1}</beats><beats-type>4</beats-type>`
        : mode === "F" ? `<beats>4</beats><beats-type>4</beats-type>`
        : mode === "C" ? `<senza-misura/>`
        : "";
      if (t) attrs.push(`<time>${t}</time>`);
    }
    if (mi === 0) {
      attrs.push(`<staff-details><staff-lines>4</staff-lines></staff-details>`);
    }
    const clef = mi === 0 ? measures[0].clef ?? firstClefOf(sequence) : m.clef;
    if (clef) {
      attrs.push(
        `<clef><sign>${clef.letter.toUpperCase()}</sign><line>${clef.line}</line></clef>`,
      );
    }
    if (attrs.length) out.push(`<attributes>${attrs.join("")}</attributes>`);
    out.push(...m.items);
    if (m.rightBar) {
      out.push(`<barline location="right"><bar-style>${m.rightBar}</bar-style></barline>`);
    }
    out.push(`</measure>`);
  });
  out.push(`</part>`);
  out.push(`</score-partwise>`);
  return out.join("\n") + "\n";
}

function firstClefOf(sequence: Resolved["sequence"]): GabcClef | null {
  for (const ev of sequence) if ("clef" in ev) return ev.clef;
  return null;
}

/* -------------------------------- SMF -------------------------------- */

/** SMF (format 1) に直接書く。テンポ 120BPM・Choir Aahs・四分音符=480tick。 */
export function chantToSmf(chant: Chant): Uint8Array {
  const { notes } = resolve(chant.tokens);
  if (notes.length === 0) throw new Error("音符が無い gabc");
  const tpq = 480;
  const conductor = [
    { tick: 0, bytes: [0xff, 0x51, 0x03, 0x07, 0xa1, 0x20] }, // 500000µs = 120BPM
    { tick: 0, bytes: [0xff, 0x2f, 0x00] },
  ];
  const events: Array<{ tick: number; bytes: number[] }> = [
    { tick: 0, bytes: [0xc0, 52] }, // program change: Choir Aahs
  ];
  let tick = 0;
  for (const r of notes) {
    const dur = (r.duration * tpq) / 4;
    events.push({ tick, bytes: [0x90, r.midi, 90] });
    events.push({ tick: tick + dur, bytes: [0x80, r.midi, 64] });
    tick += dur;
  }
  events.push({ tick, bytes: [0xff, 0x2f, 0x00] });
  return writeSmfBytes({ format: 1, division: tpq, tracks: [conductor, events] });
}

/* ------------------------- SMF ライター（自前） ------------------------- */

interface SmfOut {
  format: number;
  division: number;
  tracks: Array<Array<{ tick: number; bytes: number[] }>>;
}

function packVarlen(v: number): number[] {
  const stack = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    stack.push((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return stack.reverse();
}

export function writeSmfBytes(smf: SmfOut): Uint8Array {
  const chunks: number[] = [];
  const push = (...b: number[]) => {
    for (const x of b) chunks.push(x);
  };
  push(0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6);
  push((smf.format >> 8) & 0xff, smf.format & 0xff);
  push(0, smf.tracks.length);
  push((smf.division >> 8) & 0xff, smf.division & 0xff);
  for (const t of smf.tracks) {
    const body: number[] = [];
    let last = 0;
    for (const e of t) {
      const dt = Math.max(0, e.tick - last);
      last = Math.max(last, e.tick);
      for (const x of packVarlen(dt)) body.push(x);
      for (const x of e.bytes) body.push(x);
    }
    push(0x4d, 0x54, 0x72, 0x6b);
    const len = body.length;
    push((len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff);
    for (const x of body) chunks.push(x);
  }
  return new Uint8Array(chunks);
}
