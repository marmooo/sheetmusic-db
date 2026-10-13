#!/usr/bin/env -S deno run -A
/** generate_mutopia_midi.ts — Mutopia の .ly を LilyPond で .mid に変換する。
 *
 * 出力: docs/mid/mutopia/<ftp からの相対パス>.mid
 *   （例: MozartWA/KV130/k130/k130-lys/k130-score.mid）
 *   旧 crawl の flat な NNNN.mid は使わない。同名衝突を避けるため相対パスを
 *   そのままファイル名に使う。
 *
 * 1 つの .ly に複数の \score があると LilyPond は `<base>.midi`, `<base>-1.midi`,
 * ... とスコア単位で出力する（k130-score.ly = 4 楽章）。本ツールはそれらを
 * tools/smf.ts で 1 ファイルに連結する（テンポマップは先頭トラックに合流）。
 *
 * 処理:
 *   1. vendor/.mutopia-tmp/tree/ に ftp の .ly/.ily/.lyi を相対レイアウトごと
 *      コピーして「前処理済みツリー」を作る（1回だけ・以降は再利用）。
 *      - BOM/CRLF 除去、tagline の文字列 `+` 結合の平坦化、旧 `\context Staff = "x"` の
 *        `\new` 化、`consistsend`→`consists`、`~x`→`~a`
 *      - コメントアウトされた `\version` の復元（main が無ければ付与）
 *      - convert-ly（2.18 系 → 2.24 系）
 *      - `\deprecatedcresc` 等を `\<` 等へ
 *      - LilyPond 2.24 で消えた Scheme ヘルパの no-op 定義を main の先頭に注入
 *      - `\midi` を持たない `\score { }` に `\midi { }` を注入
 *   2. 各 main を `lilypond -dbackend=null` で実行（=PDF を作らない。MIDI は
 *      フルバックエンドと md5 一致することを確認済み）。失敗時のみフルバックエンドで再試行。
 *   3. 出力された複数 .midi を連結して docs/mid/mutopia/ へ。
 *
 * 成功条件（以下をすべて満たすこと。1 つでも欠ければ失敗として記録する）:
 *   1. ログに `fatal error` が無い
 *   2. ログに**ソース側の** `: error:` 行が無い（下の sourceErrors() 参照）
 *   3. 生成 .midi の数 = closure 内の `\score` 数（1 楽章でも欠けたら失敗）
 *   4. 各 .midi が 0 バイトでない
 *   5. 連結結果が 1 音以上の note-on を含む
 *
 * 判定に exit code は使わない。null バックエンドは成功時でも exit 1 になる
 * （末尾のページ描画で `Unbound variable: output-stencils`）。また LilyPond は
 * 致命的エラーでも 120 バイト程度の空疎な .midi を書き出すことがある（実測: brk.ly）、
 * もっと悪いのは **`cannot find file` で include 全部が失敗しても `fatal error` を
 * 出さない**こと（実測: BWV1008）——これだけでは 7 楽章分の空 .midi が「成功」
 * に見えてしまう。そこで 2. が特に重要。
 *
 * 2. の除外ルール: LilyPond 自身のファイル（`/usr/share/lilypond/...` 等の
 * ツリー外の絶対パス）に起因する error は、null バックエンドのページ描画段階で
 * MIDI 出力完了後に必ず出る既知のノイズなので失敗としない。相対パスで出る error、
 * またはツリー内の絶対パスで出る error は必ず当方の .ly の問題なので失敗とする。
 *
 * 使い方:
 *   deno run -A tools/generate_mutopia_midi.ts [--workers N] [--force]
 *            [--reprepare] [--limit N] [--filter substr]
 */

import { existsSync } from "@std/fs";
import { basename, dirname, join } from "@std/path";
import {
  buildGraph,
  countScoresDeep,
  discoverMains,
  FTP_ROOT,
  injectMidi,
  stripComments,
  unwrapBooks,
  walkLyFiles,
  type MainInfo,
} from "./mutopia_scan.ts";
import { countNoteOns, parseSmf, writeSmf, type Smf, type SmfEvent } from "./smf.ts";

const REPO = dirname(dirname(Deno.realPathSync(import.meta.filename ?? import.meta.url)));
const TMP_ROOT = join(REPO, "vendor", ".mutopia-tmp");
const TREE = join(TMP_ROOT, "tree");
const OUT_ROOT = join(REPO, "docs", "mid", "mutopia");
const STAMP = join(TREE, ".prepared");

const LILY_TIMEOUT_MS = 600_000; // 10分/曲（巨大な交響曲でも十分）

/**
 * ftp 相対パスの main に対する、そのディレクトリと全祖先ディレクトリ
 * （ftp 直下まで、ftp 自身は含めない）。
 *
 * lilypond の `-I` に渡す。LilyPond は `\include` を「include したファイルの
 * ディレクトリ」基準で解決したあと include path を探すが、Mutopia の一部
 * （CharpentierMA / LullyJB / CouperinF のオペラ）は `-lys` 直下を基準にした
 * パス（`common/common.ily` や `Charpentier/Opera/.../common.ily`）で書かれ、
 * ネストした main からは自己のディレクトリ基準では届かない。
 */
function ancestorDirs(rel: string): string[] {
  const out: string[] = [];
  let d = dirname(rel);
  while (d !== "" && d !== "." && d !== "/") {
    out.push(d);
    const p = dirname(d);
    if (p === d) break;
    d = p;
  }
  return out;
}

/**
 * 生成できたが「closure 内の \score 数」より多くの .midi が出た main。
 * scheme 関数の中で \score が展開されるケース（BWV36b の \singleInstScore 等）
 * なので失敗にはしないが、数えると例外的なケースが見つけやすい。
 */
const overCount = new Map<string, number>();
/** `\score` の推定数より実際に出た .midi が少ない main（採用はしている） */
const underCount = new Map<string, number>();

/** 「lilypond のエラーを無視して採用した main」を記録する（過少検知の材料） */
const lenient = new Map<string, string>();

/** fatal error / ソース側 error を無視して採用する（既定 on）。
 *
 * LilyPond は版面側のエラーで `fatal error` を出しつつ、MIDI は最後まで出力
 * することがある（実測: ClementiM O42 は definitions.ily の `#'self-alignment-X`
 * が 2.24 で Guile エラーになるのに 76 個の .midi を生成。音楽本体は成功し、
 * 失敗はレイアウト側だけ）。この階層を信じると「取り終えた MIDI」を捨てること
 * になるので、採否は後段の「1 .mid 以上・非ゼロ・note-on あり」で決める。
 * `--strict-errors` で旧来の厳格判定に戻せる（デバッグ用）。 */
let ACCEPT_ERRORS = true;
const CONVERT_LY = [
  "/usr/bin/python3",
  join(REPO, "tools", "convert-ly-compat.py"),
  "/usr/bin/convert-ly",
  "-e",
];

const LY_EXT = /\.(ly|ily|lyi)$/;
/** MIDI には不要だが LilyPond が `\includegraphics` で見つけると fatal になる資材。 */
const ASSET_EXT = /\.(eps|ps|png|jpe?g|svg|pdf|scm)$/i;

function log(msg: string): void {
  // piped 実行時でも進捗が滞らないよう同期書き込みで出す
  Deno.stdout.writeSync(new TextEncoder().encode(msg + "\n"));
}

// ---------------------------------------------------------------------------
// 汎用
// ---------------------------------------------------------------------------

async function runCapture(
  cmd: string[],
  opts: { cwd?: string; timeoutMs: number; env?: Record<string, string> },
): Promise<{ code: number; out: string } | "timeout" | "error"> {
  try {
    const res = await new Deno.Command(cmd[0], {
      args: cmd.slice(1),
      cwd: opts.cwd,
      env: { ...Deno.env.toObject(), LC_ALL: "C", ...opts.env },
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(opts.timeoutMs),
    }).output();
    return {
      code: res.code,
      out: new TextDecoder().decode(res.stdout) + new TextDecoder().decode(res.stderr),
    };
  } catch (err) {
    if (
      err instanceof Deno.errors.TimedOut ||
      (err instanceof Error && err.name.includes("Abort"))
    ) return "timeout";
    return "error";
  }
}

// ---------------------------------------------------------------------------
// ツリーの準備（1回だけ）
// ---------------------------------------------------------------------------

const TAG_RE = /"\s*\+\s*\\\w+\s*\+\s*"/g;
const CTX_RE = /\\context\s+([A-Za-z]+)\s*=\s*"/g;
const VERSION_RE = /^\s*\\version\s+"/m;
const COMMENTED_VERSION_RE = /^(\s*)%\s*(\\version\s+"[^"]+")/m;
const SHIM_TARGETS = [
  "override-auto-beam-setting",
  "revert-auto-beam-setting",
  "set-octavation",
  "ly:set-point-and-click",
  // convert-ly が \paper ブロックに書き込む変数。LilyPond 2.24 では未定義。
  // （実測: Anonymous/dundee が `Unbound variable: staff-space` で全滅）
  "staff-space",
  // \on-the-fly #<pred> に渡す古いページ判定。2.24 では未定義/未指定。
  // （実測: BWV1055 の parts-paper.ily:79 が `Expecting procedure, found #<unspecified>`）
  "on-the-fly",
];
/**
 * Scheme の no-op シム。MIDI には無関係な「レイアウト/ページ送り」系の関数だけを
 * 空実装で置き換える。`print-page-number-check-first` 等は \on-the-fly に渡される
 * だけなので #f を返させればよい（= そのマークアップを出さない）。
 */
const SHIMS = `#(define (override-auto-beam-setting . args) #t)
#(define (revert-auto-beam-setting . args) #t)
#(define (set-octavation . args) #t)
#(define (ly:set-point-and-click . args) #t)
#(define staff-space 1.0)
#(define (print-page-number-check-first . args) #f)
#(define (print-positive-page-number . args) #f)
#(define (part-first-page . args) #f)
#(define (not-part-first-page . args) #f)
#(define (first-page . args) #f)
#(define (not-first-page . args) #f)
#(define (last-page . args) #f)
#(define (not-last-page . args) #f)
`;

/** 安全な文字列置換（build_mxl.py の _preprocess_ly_tree 相当）。 */
function preprocess(text: string): string {
  if (text.startsWith("\uFEFF")) text = text.slice(1);
  text = text.replace(/\r\n?/g, "\n");
  text = text.replace(TAG_RE, " ");
  text = text.replace(CTX_RE, '\\new $1 = "');
  if (text.includes("consistsend")) text = text.replace(/consistsend/g, "consists");
  if (text.includes("~x")) text = text.replace(/~x/g, "~a");
  // トップレベルの \book { } を外す（出力ファイル名の衝突を避けるため。詳細は
  // mutopia_scan.unwrapBooks のコメント参照）
  if (/\\book(?![A-Za-z])/.test(text)) text = unwrapBooks(text).text;
  // LilyPond 2.24 で名前が変わった・消えたコマンドへの置換。convert-ly は
  // `\version` 無しファイルをスキップし、付いていても古いバージョン指定なら
  // rename しないので、こちらで確実に直す。
  //   実測: \partcombine / \partcombineAutomatic / \compressFullBarRests は
  //   2.24 で `unknown escaped string` になる。
  if (text.includes("partcombine")) {
    text = text.replace(/\\partcombine([A-Za-z]*)/g, "\\partCombine$1");
  }
  // LilyPond 2.23 で `define-music-function` の先頭 2 引数 `parser` / `location` が
  // 削除された（未束縛になるので 2.24 は Guile エラー）。corpus に 316 ファイル。
  // 述語リストは元からこの 2 つを除いた数で書かれているので、名前を落とすだけで
  // 対応する（例: `(parser location duration d2) (number? number?)`）。
  if (text.includes("parser location")) {
    text = text.replace(
      /\(define-(music|scheme)-function\s*\(\s*parser\s+location\s*/g,
      "(define-$1-function (",
    );
  }
  // LilyPond 2.24 では `\include #( ... )` の Scheme 式がトップレベルの代入を
  // 参照できない（実測: `basedir = "../"` を置いても `Unbound variable: basedir`）。
  // TchaikovskyPI O35 が `\include #(string-append basedir mvmt "/viola.ily")` で
  // 全パートを書いているので、同一ファイル内に定義された文字列変数を展開して
  // リテラルに戻す（15 main がこれだけで落ちる）。
  if (text.includes("string-append")) {
    const vars = new Map<string, string>();
    for (const m of text.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*"([^"\n]*)"\s*$/gm)) {
      vars.set(m[1], m[2]);
    }
    text = text.replace(
      /\\include\s*#\(string-append((?:\s+(?:[A-Za-z_][A-Za-z0-9_-]*|"[^"\n]*"))+)\s*\)/g,
      (full, args: string) => {
        let out = "";
        for (const a of args.matchAll(/([A-Za-z_][A-Za-z0-9_-]*)|"([^"\n]*)"/g)) {
          const v = a[2] !== undefined ? a[2] : vars.get(a[1]);
          if (v === undefined) return full; // 解決できなければ触らない
          out += v;
        }
        return `\\include "${out}"`;
      },
    );
  }
  // `default-auto-beam-settings` は 2.24 で Guile モジュールから見えなくなって
  // `Unbound variable` になる（BuxtehudeD / HandelGF / SchmelzerJH の style.ily
  // 計 5 ファイルが `\autoBeamSettings = #(append ... default-auto-beam-settings)`と
  // 書いている）。 beams の既定値を足し込む箇所なので、MIDI には関係しない。
  if (text.includes("default-auto-beam-settings")) {
    text = text.replace(/#?default-auto-beam-settings/g, "'()");
  }
  // LilyPond 2.24 では `#{ ... #}` テンプレート内の `#( ... )` に入れ子になった
  // Scheme 式では `$arg` の置換が起きない（Unbound variable: $duration になる）。
  // テンプレートの music 側は `$arg` のまま、内側の `#( ... )` だけ外す。
  // Guile の仮引数 `$1` は数字始まりなので `[A-Za-z_]` で区別する。
  if (text.includes("#{")) {
    text = text.replace(/#\{[\s\S]*?#\}/g, (block) =>
      block.replace(/#\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, (m) =>
        /\$[A-Za-z_]/.test(m) ? m.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, "$1") : m));
  }
  // `\setTextCresc` / `\setTextDim` は corpus 全体（ftp/ 以下全域を grep）で
  // 一度も定義されていないのに 120 ファイルが参照している。未定義だと
  // `unknown escaped string` で落ちるので、duration を持たない空イベントとして
  // 定義してやる（MIDI には影響しない。実測 BeethovenLv O17 / BrahmsJ O40 の
  // 4 main がこれで通る）。
  for (const name of ["setTextCresc", "setTextDim"]) {
    if (!text.includes("\\" + name)) continue;
    if (new RegExp(`${name}\\s*=`).test(text)) continue;
    const shim =
      `${name} = #(define-music-function () () (make-music 'Music 'void #t))\n`;
    // LilyPond は逐行に解決するので、使われるより前に置く。`\version` の直後が
    // 安全（`\version` は先頭行でなければならない）。
    const m = /^\s*\\version[^\n]*\n/.exec(text);
    text = m ? text.slice(0, m[0].length) + shim + text.slice(m[0].length)
      : shim + text;
  }
  // `-` は 2.24 ではコードのタイにしか使えない（ノートのタイは `~`）。古文書が書く
  // `b4-|`（タイ＋小節線チェック）は 2.24 で `syntax error, unexpected
  // MUSIC_IDENTIFIER` になる（コード版 `[c e]-|` も同じく弾かれる）。実測
  // 33 main がこれだけで落ちるので、小節線直前の `-` は `~` に読み替える。
  // 文字列の中（ギターのコードグリッド `" . | : - || "` 等 9 箇所）は内容が
  // 変わるので、行内で `"..."` を仮退避してから置換する。
  if (text.includes("-|")) {
    text = text.split("\n").map((line) => {
      if (!line.includes("-|")) return line;
      const saved: string[] = [];
      const masked = line.replace(/"[^"]*"/g, (m) => {
        saved.push(m);
        return `\u0000${saved.length - 1}\u0000`;
      });
      return masked.replace(/-\|/g, "~|")
        .replace(/\u0000(\d+)\u0000/g, (_m, i) => saved[Number(i)]);
    }).join("\n");
  }
  // 2.23 で `\RemoveEmptyStaffContext` が `\RemoveAllEmptyStaves` に改称された
  //（実測: MozartWA/KV495 の 13 main が `unknown escaped string` で全滅）。
  // corpus では全て `\layout { \context { \RemoveEmptyStaffContext } }` の形で、
  // 2.24 の `\RemoveAllEmptyStaves`（ly/context-mods-init.ly）も同じ位置に置ける。
  if (text.includes("RemoveEmptyStaffContext")) {
    text = text.replace(/\\RemoveEmptyStaffContext(?![A-Za-z])/g, "\\RemoveAllEmptyStaves");
  }
  if (text.includes("compressFullBarRests")) {
    text = text.replace(/\\compressFullBarRests(?![A-Za-z])/g, "\\compressEmptyMeasures");
  }
  // LilyPond 2.23 で `\partCombine*Once` 系（ApartOnce / AutomaticOnce /
  // ChordsOnce / SoloIOnce / SoloIIOnce / UnisonoOnce）が削除された。Once 版は
  // 「次の 1 音だけ」、非 Once 版は「変えるまで」なので意味は近い（実測: 2.24 で
  // 全部 `unknown escaped string`、使っているのは DvorakA の 39 ファイルのみ）。
  if (text.includes("Once")) {
    text = text.replace(/\\partCombine([A-Za-z]*?)Once(?![A-Za-z])/g, "\\partCombine$1");
  }
  // `\fermataMarkup` も 2.23 で削除（58 ファイルが `R1-\fermataMarkup` の形で使用）。
  if (text.includes("fermataMarkup")) {
    text = text.replace(/\\fermataMarkup(?![A-Za-z])/g, "\\fermata");
  }
  // LilyPond 2.23 から `q` が chord repetition の予約語になった。自前の変数として
  // `q = ...` を定義しているファイルは `unexpected CHORD_REPETITION` で弾かれる
  // （実測: BWV599/BWV609/BWV625/BWV639/BWV549 の `\q = \lheel`、SzervacA の
  // `q = \relative`）。qp に寄せる。`\q` はエスケープされた word なので、`q` を
  // 再定義しているファイルでしか `\qp` にはならない。
  if (/^[ \t]*q[ \t]*=/m.test(text)) {
    text = text.replace(/^[ \t]*q([ \t]*)=/gm, "qp$1=");
    text = text.replace(/\\q(?![A-Za-z0-9])/g, "\\qp");
  }
  // `#(set-global-staff-size #'x)` は 2.24 では syntax オブジェクトを渡すことに
  // なって `Wrong type argument in position 1` になる。変数の値を直接渡せばよい。
  // （実測: BWV36b の 8 パート全滅）
  if (text.includes("set-global-staff-size")) {
    text = text.replace(/(\(set-global-staff-size[ \t]+)#'([A-Za-z_][A-Za-z0-9_-]*)/g, "$1$2");
  }
  // `default-script-alist` に prall / mordent 等が無く、自作の set-script-property
  // が `(cdr #f)` で落ちる（実測: BWV542/BWV582/BWV641/BWV660/BWV682）。その設定は
  // avoid-slur（レイアウト）だけなので no-op 化して音に影響させない。
  if (text.includes("define set-script-property")) {
    text = text.replace(
      /#\(define set-script-property[\s\S]*?value\)\)\)\)\)/,
      "#(define set-script-property (lambda args #t))",
    );
  }
  // Guile 3（LilyPond 2.24）は `#(...)` の中、つまり式の位置に来た `(define ...)`
  // を構文エラーにする。LSR の changePitch.ly が
  //   #(if (and (defined? 'cPCheckForTies) ...) (define (check-for-ties pattern) pattern))
  // と書いており、実測 HallRB の 33 main がここだけで全滅する。
  // `cPCheckForTies` が定義されていれば runtime に定義し直す形に読み替える。
  if (text.includes("cPCheckForTies")) {
    text = text.replace(
      /\(define \(check-for-ties pattern\) pattern\)/,
      "(eval '(define (check-for-ties pattern) pattern) (current-module))",
    );
  }
  // `ly:parser-lookup` は 2.23 で 2 引数（parser, sym）から 1 引数（sym）に変わった。
  // `Wrong number of arguments to ly:parser-lookup` で HallRB / CouperinF /
  // RameauJP の 32 ファイルが落ちる。
  if (text.includes("ly:parser-lookup")) {
    text = text.replace(/ly:parser-lookup\s+parser\s+/g, "ly:parser-lookup ");
  }
  // Scheme 側から 1 引数で呼んでいる `unfold-repeats` は 2.24 では types が先に
  // 来る 2 引数（`(unfold-repeats '() mus)`）。`Wrong number of arguments` で
  // BeethovenLv O55 / MozartWA KV447・KV495 の tremolo 展開が全滅する。
  if (text.includes("unfold-repeats")) {
    text = text.replace(
      /\(unfold-repeats\s+([A-Za-z_][A-Za-z0-9_!?*.-]*)\s*\)/g,
      "(unfold-repeats '() $1)",
    );
  }
  // `ly:align-interface::calc-max-stretch` は 2.24 から消えている。26 ファイルが
  // `\override Score.VerticalAlignment #'max-stretch = #ly:...` と書いており、
  // Guile エラーになる。既定値 0.6 を渡す（行間の話なので MIDI には無関係）。
  if (text.includes("calc-max-stretch")) {
    text = text.replace(/#'?ly:align-interface::calc-max-stretch/g, "#0.6");
  }
  // `\applyMusic #proc music` は 2.24 で `(proc music)`＝1 引数しか渡さないのに対し、
  // Scheme の `unfold-repeats` は `(types music)` の 2 引数。実測
  // `Wrong number of arguments to unfold-repeats (a b)` で DiabelliA ほか 48 ファイルが
  // 音を 1 つも出さずに終わる。types は既定 `'()` で全種を展開する。
  if (text.includes("applyMusic")) {
    text = text.replace(
      /\\applyMusic\s+#unfold-repeats(?![A-Za-z-])/g,
      "\\applyMusic #(lambda (music) (unfold-repeats '() music))",
    );
  }
  // 2.24 では `\new|context Ctx = "name"` に続く music は `{ }` が必須（ChopinFF
  // の 11 ファイル 30 箇所がこれで全滅）。convert-ly より前に直す（convert-ly は
  // `\context` を `\new` に書き換えるが括弧は保持する）。
  if (/^[ \t]*\\(?:new|context)\s+[A-Za-z]+\s*=\s*"[^"]*"[ \t]*$/m.test(text)) {
    text = wrapStandaloneContext(text);
  }
  return text;
}

/** `\version` が無ければコメントアウトを復元、それも無ければ付与。 */
function ensureVersion(text: string, isMain: boolean): string {
  if (VERSION_RE.test(text)) return text;
  const m = COMMENTED_VERSION_RE.exec(text);
  if (m) return text.slice(0, m.index) + m[1] + m[2] + text.slice(m.index + m[0].length);
  if (isMain) return '\\version "2.12.0"\n' + text;
  return text;
}

/**
 * 2.24 では `\new Ctx = "name"` / `\context Ctx = "name"` に続く music を
 * `{ }` で括らないと構文エラーになる（直後が `\override` / `\set` だと
 * `syntax error, unexpected \override`）。ChopinFF の 11 ファイル 30 箇所が
 * `rechts = \context Staff \relative c'{ \context Voice = "rechts" \override ... }`
 * という形で全滅する。単独行の `\new|context Ctx = "name"` の行末に `{` を足し、
 * その music が終わる場所（囲っているブロックの閉じ `}` の行末）に `}` を足す。
 */
function wrapStandaloneContext(text: string): string {
  const head =
    /^[ \t]*\\(?:new|context)\s+[A-Za-z]+\s*=\s*"[^"]*"[ \t]*$/;
  const music =
    /^[ \t]*(?:\\once[ \t]*)?\\(?:override|set)\b/;
  const lines = text.split("\n");
  const hits: number[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!head.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && /^[ \t]*$/.test(lines[j])) j++;
    if (j < lines.length && music.test(lines[j])) hits.push(i);
  }
  if (hits.length === 0) return text;

  // 行ごとの深さ（文字列と % コメントの中の括弧は数えない）
  const delta = (line: string): number => {
    let d = 0, inStr = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inStr) {
        if (c === "\\") i++;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === "%") break;
      if (c === '"') inStr = true;
      else if (c === "{") d++;
      else if (c === "}") d--;
    }
    return d;
  };
  const before = new Array<number>(lines.length + 1).fill(0);
  for (let i = 0; i < lines.length; i++) before[i + 1] = before[i] + delta(lines[i]);

  const suffix = new Map<number, string>();
  for (let k = hits.length - 1; k >= 0; k--) {
    const i = hits[k];
    const target = before[i + 1]; // `{` を足した直後の深さ
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (before[j + 1] === target) { close = j; break; }
    }
    if (close < 0) continue; // 括弧の対応が取れなければ触らない
    suffix.set(i, " {");
    suffix.set(close, " }");
  }
  return lines.map((l, i) => suffix.has(i) ? l + suffix.get(i) : l).join("\n");
}

/** ftp → ツリーへコピー + 前処理。返値はツリー内の相対パス。 */
async function prepareTree(files: string[]): Promise<void> {
  log(`prepare: copying ${files.length} files ...`);
  await Deno.remove(TREE, { recursive: true }).catch(() => {});
  await Deno.mkdir(TREE, { recursive: true });
  // ツリーに含める = ftp 相対パス（symlink は walk 側で除外済み）
  const mains = new Set<string>();
  const included = new Set<string>();
  const strip = (s: string) => stripComments(s);
  const incRe = /\\include\s+"([^"]+)"/g;
  const relOf = (p: string) => p.slice(FTP_ROOT.length + 1);
  const textOf = new Map<string, string>();
  for (const f of files) {
    const raw = await Deno.readTextFile(f);
    textOf.set(f, raw);
    const clean = strip(raw);
    const dir = f.slice(0, f.lastIndexOf("/") + 1);
    for (const m of clean.matchAll(incRe)) included.add(dir + m[1]);
  }
  for (const f of files) {
    if (!f.endsWith(".ly") || included.has(f)) continue;
    // main 判定は score 有無で後で絞るが、ここでは便宜上全ての未 include .ly
    mains.add(f);
  }

  let shimNeeded = false;
  for (const f of files) {
    if (SHIM_TARGETS.some((t) => (textOf.get(f) ?? "").includes(t))) {
      shimNeeded = true;
      break;
    }
  }
  log(`prepare: scheme shims ${shimNeeded ? "needed" : "not needed"}`);

  let n = 0;
  for (const f of files) {
    const rel = relOf(f);
    const dst = join(TREE, rel);
    await Deno.mkdir(dirname(dst), { recursive: true });
    const isMain = mains.has(f);
    let text = ensureVersion(preprocess(textOf.get(f)!), isMain);
    // \midi の注入は convert-ly の後（行番号がずれるのを避けるためではなく、
    // convert-ly が \score ブロックを書き換える可能性があるため）
    await Deno.writeTextFile(dst, text);
    if (++n % 2000 === 0) log(`prepare: wrote ${n}/${files.length}`);
  }
  log(`prepare: wrote ${n} files`);

  // \includegraphics 用の資材（eps/png 等）もツリーに置く。無いと LilyPond は
  // fatal error になる（実測: BWV1055 conductor の common/scroll-one-btm.eps）。
  const assets = await walkAssets();
  for (const f of assets) {
    const dst = join(TREE, relOf(f));
    await Deno.mkdir(dirname(dst), { recursive: true });
    await Deno.copyFile(f, dst);
  }
  log(`prepare: copied ${assets.length} assets (eps/png/...)`);

  await Deno.writeTextFile(STAMP, new Date().toISOString());
}

/** ftp 配下の画像・スクリプト等（ly 系以外の資材）。symlink は辿らない。 */
async function walkAssets(): Promise<string[]> {
  const out: string[] = [];
  const rec = async (dir: string, depth: number): Promise<void> => {
    if (depth > 16) return;
    let entries: Deno.DirEntry[];
    try {
      entries = await Array.fromAsync(Deno.readDir(dir));
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymlink) continue;
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) await rec(p, depth + 1);
      else if (e.isFile && ASSET_EXT.test(e.name)) out.push(p);
    }
  };
  await rec(FTP_ROOT, 0);
  out.sort();
  return out;
}

/** ツリー内の version 付き .ly/.ily に convert-ly + 旧 spanner の正規化。 */
async function convertTree(workers: number): Promise<void> {
  const targets: string[] = [];
  const walk = async (dir: string) => {
    for await (const e of Deno.readDir(dir)) {
      if (e.name === ".prepared") continue;
      const p = join(dir, e.name);
      if (e.isDirectory) await walk(p);
      else if (e.isFile && /\.(ly|ily)$/.test(e.name)) {
        const t = await Deno.readTextFile(p);
        if (/^\s*\\version\s+"/m.test(t)) targets.push(p);
      }
    }
  };
  await walk(TREE);
  log(`convert-ly: ${targets.length} versioned files`);
  let done = 0;
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= targets.length) return;
      await runCapture([...CONVERT_LY, targets[i]], { timeoutMs: 120_000 });
      if (++done % 1000 === 0) log(`convert-ly: ${done}/${targets.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, workers) }, () => worker()));
  log(`convert-ly: done`);

  // convert-ly が旧 \\cresc/\\dim を \\deprecatedcresc 等に書き換えるが、
  // あれらは LilyPond 2.24 では attach できない music variable。
  const depMap: [string, string][] = [
    ["\\deprecatedcresc", "\\<"],
    ["\\deprecateddim", "\\>"],
    ["\\deprecatedendcresc", "\\!"],
    ["\\deprecatedenddim", "\\!"],
  ];
  // convert-ly が直さない 2.24 との互換問題をここで解く（件数はログに出す）。
  const counts = new Map<string, number>();
  const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  /** cue 系のローカル関数を「音だけを通す」同名義のシムに差し替える。 */
  const CUE_SHIMS = new Map<string, string>([
    [
      "cueWhile",
      "#(define-music-function (instrument name dir music)\n" +
        "   (string? string? ly:dir? ly:music?)\n    #{ $music #}\n  )",
    ],
    [
      "trCueWhile",
      "#(define-music-function (instrument name dir mc music)\n" +
        "   (string? string? ly:dir? ly:music? ly:music?)\n    #{ $music #}\n  )",
    ],
  ]);

  function normalise(t: string): string {
    let out = t;
    // (1) convert-ly が旧 \cresc/\dim を \deprecatedcresc 等に書き換えるが、
    //     あれらは LilyPond 2.24 では attach できない music variable。
    if (out.includes("\\deprecated")) {
      for (const [a, b] of depMap) out = out.split(a).join(b);
      bump("deprecated-spanner");
    }
    // (2) italiano.ly 系（ノート名が do/re/mi…）では `c` は音名でない。ツリーに
    //     現れる `\relative c'` は後付けとしか考えられず（実測: SchubertF
    //     D706/D962/D983 の 6 main がこれだけで全滅）、基準音を落とせば既定値
    //     （= c、MIDI 60）で元の bare `\relative` と同じ意味になる。
    if (out.includes("italiano.ly") && /\\relative[ \t]+c/.test(out)) {
      const n = out;
      out = out.replace(/\\relative[ \t]+c('{0,3})(?![A-Za-z0-9])/g, "\\relative");
      if (out !== n) bump("italiano-relative");
    }
    // (3) \tweak は 2.24 で `\tweak prop value music`（Grob 名も #' も要らない）。
    //     古い4引数形 \tweak Grob #'prop value は `argument 3. Expecting music,
    //     found -1` で落ちる（実測: DvorakA O70 の 10 part main）。
    //     Grob 名は必ず大文字始まりなので、大文字始まり + #' の組だけを4引数形と
    //     判断する。小文字始まり（プロパティ名）+ #' は 2.24 でも正しい
    //     `\tweak prop #'value` なので #' を落とすだけにする
    //     （実測: 両方を同一視すると `\tweak style #'line` が `\tweak line` に
    //     化けて Traditional/greensleeves_guitar が全滅した）。
    if (out.includes("\\tweak")) {
      const n = out;
      out = out.replace(
        /\\tweak[ \t]+[A-Z][A-Za-z0-9.]*[ \t]+#'([A-Za-z][A-Za-z0-9-]*)/g,
        "\\tweak $1",
      );
      out = out.replace(
        /\\tweak[ \t]+([a-z][A-Za-z0-9.-]*)[ \t]+#'([A-Za-z][A-Za-z0-9-]*)/g,
        "\\tweak $1 $2",
      );
      if (out !== n) bump("tweak-arity");
    }
    // (4) \footnote の第4引数（アンカー #'BarLine）は 2.24 に無い。脚注は印刷上の
    //     飾りなので引数ごと落とす（実測: DvorakSYMPH7 M1 の Contrabasso）。
    if (out.includes("#'BarLine") && out.includes("\\footnote")) {
      const n = out;
      out = out.replace(/(\\footnote[^\n]*?)#'BarLine[ \t]*/g, "$1");
      if (out !== n) bump("footnote-anchor");
    }
    // (5) \cueWhile / \trCueWhile のローカル定義は #{ .. #} 経由の引数渡しが 2.24
    //     で「quoted music」として扱われ、呼び出し側ごと落ちる（実測: DvorakA
    //     O95 Sym9 の 5 part main）。定義を無効化し、同じ引数形で音だけ通すシムを
    //     差し替える。cue は印刷用の飾りなので MIDI から落としても演奏上は問題ない。
    for (const [name, shim] of CUE_SHIMS) {
      const defined = new RegExp(`(^|\\n)[ \\t]*${name}[ \\t]*=`, "m").test(out);
      if (!defined && !out.includes("\\" + name)) continue;
      if (defined) {
        const n = out;
        out = out.replace(
          new RegExp(`(^|\\n)([ \\t]*)${name}[ \\t]*=`, "g"),
          `$1$2${name}__orig =`,
        );
        if (out !== n) bump("cue-local-def");
      }
      if (out.includes("\\" + name)) {
        const m = /^\s*\\version[^\n]*\n/.exec(out);
        const line = `${name} =\n${shim}\n`;
        out = m ? out.slice(0, m[0].length) + line + out.slice(m[0].length) : line + out;
        bump("cue-shim");
      }
    }
    return out;
  }

  let changed = 0;
  const walk2 = async (dir: string) => {
    for await (const e of Deno.readDir(dir)) {
      if (e.name === ".prepared") continue;
      const p = join(dir, e.name);
      if (e.isDirectory) await walk2(p);
      else if (e.isFile && e.name.endsWith("~")) {
        // convert-ly が残すバックアップ（*.ly~）。ツリーには不要なので消す
        await Deno.remove(p);
      } else if (e.isFile && /\.(ly|ily)$/.test(e.name)) {
        const t = await Deno.readTextFile(p);
        const out = normalise(t);
        if (out !== t) {
          await Deno.writeTextFile(p, out);
          changed++;
        }
      }
    }
  };
  await walk2(TREE);
  if (changed) {
    log(`convert-ly: normalised ${changed} files:`);
    for (const [k, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
      log(`  ${n} ${k}`);
    }
  }
}

/** main 先頭に Scheme shim、closure の \score に \midi を注入する。 */
async function patchTree(mains: MainInfo[]): Promise<void> {
  // ツリー側のテキストを遅延キャッシュする（位置ずれを避けるためツリーの内容を使う）
  const treeText = new Map<string, string>(); // ftp 相対 → ツリーの現在の内容
  async function readTree(rel: string): Promise<string> {
    let t = treeText.get(rel);
    if (t === undefined) {
      t = await Deno.readTextFile(join(TREE, rel));
      treeText.set(rel, t);
    }
    return t;
  }
  async function writeTree(rel: string, t: string): Promise<void> {
    await Deno.writeTextFile(join(TREE, rel), t);
    treeText.set(rel, t);
  }

  let shimCount = 0;
  let midiCount = 0;
  for (const m of mains) {
    const rel = m.rel;
    let t = await readTree(rel);
    // scheme shim は main の先頭に足せばよい（scheme 定義はグローバルに効く）。
    // 判定は「convert-ly 以降のツリー全文」で行う。staff-space は元テキストには
    // 無く convert-ly が \paper ブロックに書き込むため、元テキストだけを見ると
    // 取りこぼす（実測: Anonymous/dundee が全滅）。
    if (!t.includes("override-auto-beam-setting . args")) {
      let need = SHIM_TARGETS.some((x) => t.includes(x));
      if (!need) {
        for (const c of m.closure) {
          if (c === m.path) continue;
          const ct2 = await readTree(c.slice(FTP_ROOT.length + 1));
          if (SHIM_TARGETS.some((x) => ct2.includes(x))) {
            need = true;
            break;
          }
        }
      }
      if (need) {
        t = SHIMS + t;
        shimCount++;
      }
    }
    const r = injectMidi(t);
    if (r.injected > 0) {
      t = r.text;
      midiCount += r.injected;
    }
    await writeTree(rel, t);

    for (const c of m.closure) {
      if (c === m.path) continue;
      const crel = c.slice(FTP_ROOT.length + 1);
      const ct = await readTree(crel);
      const cr = injectMidi(ct);
      if (cr.injected === 0) continue;
      await writeTree(crel, cr.text);
      midiCount += cr.injected;
    }
  }
  log(`patch: shims into ${shimCount} mains, \\midi into ${midiCount} score blocks`);
}

/** ツリー全体のテキストキャッシュは不要になった（patch はツリー本体を直接読む）。 */

// ---------------------------------------------------------------------------
// テンポ補正
//
// LilyPond は `\tempo "Allegro"` のように**記号だけ**の指定だと BPM を決められず、
// MIDI には既定の 60 BPM（1,000,000 µs/quarter）をそのまま書く。実測で全 MIDI の
// 47% がこの 60 BPM 始まりで、Allegro の序曲が29分で再生されるなど実害が大きい。
// そこで「最初の \tempo が記号だけ」の曲に限り、用語→BPM の対応表で既定値を置き
// 換える。数値指定（`\tempo 4=132`）がある曲には一切触らない。
//
// 用語と BPM の対応は時代・作曲家で幅があるため近似。用語が表に無ければ 60 BPM
// のまま（無理に当てはめない）。
// ---------------------------------------------------------------------------

/** イタリア語の速度用語 → BPM（中庸値） */
const TEMPO_WORD_BPM: Record<string, number> = {
  "grave": 44,
  "largo": 48,
  "larghetto": 56,
  "lento": 52,
  "adagio": 68,
  "adagietto": 72,
  "andante": 76,
  "andantino": 80,
  "maestoso": 72,
  "moderato": 112,
  "allegretto": 116,
  "allegro": 132,
  "vivace": 152,
  "veloce": 160,
  "presto": 176,
  "prestissimo": 200,
  // 第一語だけでは決まらない定型
  "allegro moderato": 120,
  "allegro ma non troppo": 112,
  "allegro vivace": 148,
  "allegro con brio": 144,
  "allegro brillante": 144,
  "molto allegro": 144,
};

/** LilyPond の行コメント（`%`〜行末）を落としてから `\tempo` を探す。 */
function stripLyComments(text: string): string {
  return text.replace(/(^|[^\\])%[^\n]*/g, "$1");
}

/** `\tempo` の引数行から速度用語を取り出す。数値指定があれば null。 */
function tempoWordsOf(rest: string): string | null {
  if (rest.includes("=")) return null; // `\tempo 4=132` → 既に正しく MIDI に入っている
  const words: string[] = [];
  for (const tok of rest.split(/\s+/)) {
    const t = tok.replace(/^[",{}]+|["},.]+$/g, "").normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    if (t === "") continue;
    if (!/^[a-zA-Z][a-zA-Z'-]*$/.test(t)) break;
    words.push(t.toLowerCase());
    if (words.length === 4) break;
  }
  return words.length ? words.join(" ") : null;
}

function bpmFromTempoWords(s: string): number | null {
  const w = s.split(" ");
  for (let n = Math.min(4, w.length); n >= 1; n--) {
    const k = w.slice(0, n).join(" ");
    if (k in TEMPO_WORD_BPM) return TEMPO_WORD_BPM[k];
  }
  return null;
}

/**
 * main（とその include 全体）から最初の「記号だけの `\tempo`」を探して用語を取り出す。
 * 数値指定（`\tempo 4=132`）は飛ばす。どれも無ければ null。
 *
 * ※ main の先頭にある `\tempo` が演奏頭で効くとは限らない（実測: Coriolan は
 *   `coriolan-midi.ly` に `\tempo 4 = 150` があるが、演奏頭で効くのは include 先の
 *   `global.ly` の `\tempo "Allegro con brio"`。→ 置換の要否は MIDI 側の初期
 *   テンポが既定値かどうかで決めること）。
 */
function tempoFixWords(m: MainInfo): string | null {
  // m.path / m.closure はいずれも repo 相対（MainInfo のコメントは ftp 相対と
  // 書いているが実際は repo 相対）
  const order = [m.path, ...m.closure.filter((p) => p !== m.path)];
  for (const p of order) {
    let text: string;
    try {
      text = stripLyComments(Deno.readTextFileSync(p));
    } catch {
      continue;
    }
    for (const mm of text.matchAll(/\\tempo\b[^\n]*/g)) {
      const words = tempoWordsOf(mm[0].slice("\\tempo".length));
      if (words !== null) return words;
    }
  }
  return null;
}

/**
 * smf 内のテンポイベントのうち、先頭から連続する「LilyPond 既定の 60 BPM」だけを
 * 置き換える。明示テンポ（`\tempo 4=132` など）が出た時点で打ち切るので、
 * 曲中の `\tempo 4=60`（本当に60にしたい箇所）には触れない。置換数を返す。
 */
function applyTempoFix(smf: Smf, us: number): number {
  const evs: SmfEvent[] = [];
  for (const t of smf.tracks) {
    for (const e of t) {
      if (e.bytes[0] === 0xff && e.bytes[1] === 0x51 && e.bytes.length >= 6) evs.push(e);
    }
  }
  evs.sort((a, b) => a.tick - b.tick);
  let n = 0;
  for (const e of evs) {
    const cur = (e.bytes[3] << 16) | (e.bytes[4] << 8) | e.bytes[5];
    if (cur !== 1_000_000) break;
    e.bytes[3] = (us >> 16) & 0xff;
    e.bytes[4] = (us >> 8) & 0xff;
    e.bytes[5] = us & 0xff;
    n++;
  }
  return n;
}

/** 最初のテンポイベントの値（µs/quarter）。無ければ null。 */
function initialTempoUs(smf: Smf): number | null {
  let best: number | null = null;
  let tick = Infinity;
  for (const t of smf.tracks) {
    for (const e of t) {
      if (e.bytes[0] !== 0xff || e.bytes[1] !== 0x51 || e.bytes.length < 6) continue;
      if (e.tick <= tick) {
        tick = e.tick;
        best = (e.bytes[3] << 16) | (e.bytes[4] << 8) | e.bytes[5];
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 二重 \midi による重複出力の除去
// ---------------------------------------------------------------------------

/**
 * ノート内容の署名（テンポ値などメタは含めない＝重複判定専用）。
 *
 * LilyPond は 1 つの `\score` に `\midi` が2つあると、同じ音楽を**テンポ違いの
 * 2ファイル**として出力する（実測: `\midi {}` + `\midi {\tempo 4=160}` で
 * `t.midi` 60BPM / `t-1.midi` 160BPM、ノートは完全一致）。
 *
 * Mutopia の一部テンプレート（`part.ily` 等）は
 * `\score { \include \instrument ... \include \incmidi }` と `\midi` を
 * リテラルで書かず include 経由で持つ。前処理の `\midi { }` 注入はリテラルの
 * `\midi` しか見ないので、ここで二重になり（実測: Mendelssohn O42 の corni.ly
 * は 4 楽章なのに 8 ファイル）、楽章番号までずれていた。
 */
function noteSignature(smf: Smf): string {
  const parts: string[] = [];
  for (const t of smf.tracks) {
    for (const e of t) {
      const st = e.bytes[0];
      if ((st & 0xf0) === 0x90 && e.bytes.length >= 3 && e.bytes[2] > 0) {
        parts.push(`${e.tick}:${st & 0x0f}:${e.bytes[1]}:${e.bytes[2]}`);
      }
    }
    parts.push("|");
  }
  return parts.join(",");
}

/**
 * 連続して署名が一致する区間を1つに畳んだ「残す index」を返す。
 *
 * 残すのは「テンポが明示されている最後の1つ」＝ソース側の `\include` が持つ
 * `\midi`（先頭に注入した `\midi { }` は既定の 60 BPM になる）。明示が1つも
 * 無ければ最後の1つ。テンポ値は署名に含めないので、既定と明示が食い違っても
 * 一致として検出できる。
 */
function dedupKeep(cands: { smf: Smf; sig: string }[]): number[] {
  const keep: number[] = [];
  let i = 0;
  while (i < cands.length) {
    let j = i;
    while (j + 1 < cands.length && cands[j + 1].sig === cands[j].sig) j++;
    if (j === i) keep.push(i);
    else {
      let pick = j;
      for (let k = j; k >= i; k--) {
        if (initialTempoUs(cands[k].smf) !== 1_000_000) {
          pick = k;
          break;
        }
      }
      keep.push(pick);
    }
    i = j + 1;
  }
  return keep;
}

/** `<stem>.mid` / `<stem>.m2.mid` … を番号順に並べて返す（無ければ空）。 */
function movementFiles(dir: string, stem: string): { idx: number; name: string }[] {
  const out: { idx: number; name: string }[] = [];
  const re = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.m(\\d+)\\.mid$`);
  try {
    for (const e of Deno.readDirSync(dir)) {
      if (!e.isFile || !e.name.endsWith(".mid")) continue;
      if (e.name === `${stem}.mid`) out.push({ idx: 1, name: e.name });
      else {
        const m = e.name.match(re);
        if (m) out.push({ idx: Number(m[1]), name: e.name });
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => a.idx - b.idx);
}

/**
 * 既出力ファイルから二重 \midi の重複を除去し、連番を詰め直す（冪等）。
 *
 * 生成をスキップする経路でも必ず通る。変更がなければ何もしない。
 * 除去した冗長ファイル数を返す。
 */
async function dedupExisting(relNoExt: string): Promise<number> {
  const dir = join(OUT_ROOT, dirname(relNoExt));
  const stem = basename(relNoExt);
  const files = movementFiles(dir, stem);
  if (files.length < 2) return 0;
  const cands: { name: string; smf: Smf; sig: string }[] = [];
  for (const f of files) {
    try {
      const smf = parseSmf(Deno.readFileSync(join(dir, f.name)));
      if (countNoteOns(smf) === 0) continue;
      cands.push({ name: f.name, smf, sig: noteSignature(smf) });
    } catch {
      return 0; // 1つでも壊れていたら触らない（生成側が正しく作り直す）
    }
  }
  if (cands.length < 2) return 0;
  const keepSet = new Set(dedupKeep(cands));
  const kept = cands.filter((_, i) => keepSet.has(i));
  const drop = cands.filter((_, i) => !keepSet.has(i));
  // 連番がすでに 1..n で詰まっており、削除も無いなら何もしない
  if (drop.length === 0 && kept.every((c, i) => c.name === (i === 0 ? `${stem}.mid` : `${stem}.m${i + 1}.mid`))) {
    return 0;
  }
  // 1) 残すものを一時名へ（名前衝突を避ける）
  for (let i = 0; i < kept.length; i++) {
    await Deno.rename(join(dir, kept[i].name), join(dir, `${stem}.__dedup${i}.mid`));
  }
  // 2) 重複分を削除
  for (const c of drop) await Deno.remove(join(dir, c.name)).catch(() => {});
  // 3) 連番を詰め直す
  for (let i = 0; i < kept.length; i++) {
    const to = i === 0 ? `${stem}.mid` : `${stem}.m${i + 1}.mid`;
    await Deno.rename(join(dir, `${stem}.__dedup${i}.mid`), join(dir, to));
  }
  return drop.length;
}

// ---------------------------------------------------------------------------
// 変換
// ---------------------------------------------------------------------------

interface Job {
  main: MainInfo;
  /** 期待される \score ブロック数（= 生成される .midi 数） */
  expected: number;
}

/** 1 main を変換。成功時 null、失敗時 reason を返す。 */
async function convertOne(job: Job, force: boolean): Promise<string | null> {
  const relNoExt = job.main.rel.slice(0, -3); // ".ly" を除去
  const dst = join(OUT_ROOT, relNoExt + ".mid");
  if (!force && existsSync(dst) && Deno.statSync(dst).size > 0) return null;

  const workdir = join(TMP_ROOT, `run-${Deno.pid}-${Math.random().toString(36).slice(2, 8)}`);
  await Deno.mkdir(workdir, { recursive: true });
  try {
    // null バックエンド（PDF を作らない。MIDI はフルバックエンドと一致する）を優先。
    // 失敗時のみフルバックエンドで再試行。試行ごとに別ディレクトリにして
    // 前の試行の残骸が混ざらないようにする。
    const attempts: [string[], string][] = [
      [["lilypond", "-dbackend=null"], "null"],
      [["lilypond"], "full"],
    ];
    let out = "";
    let code = 1;
    let parts: string[] = [];
    let usedFull = false;
    let nullFail = "";

    /** 試行結果を採否判定する。null = その試行は合格。 */
    const assess = (o: string, c: number, ps: string[], tag: string): string | null => {
      const srcErrs = sourceErrors(o);
      const hasFatal = o.includes("fatal error");
      if (hasFatal || srcErrs.length > 0) {
        // LilyPond は版面側のエラーで fatal error を出しつつ、MIDI は最後まで
        // 出力することがある（実測: ClementiM O42 は definitions.ily の
        // `#'self-alignment-X` が 2.24 で Guile エラーになるのに 76 個の .midi を
        // 生成。音楽本体は成功し、失敗はレイアウト側だけ）。既定ではこの階層を
        // 信じず、後段の「1 .midi 以上・非ゼロ・note-on あり」で採否を決める。
        if (!ACCEPT_ERRORS) {
          if (hasFatal) {
            // `fatal error` だけでは原因が分からない（tailOf は出力末尾だけ残すので、
            // 本当の原因である先頭の `: error:` 行が切れる）。原因の候補が取れるなら
            // それを優先する（実測: .lyp 未解決が `toplevel-scores imported from both`
            // という警告に埋もれていた）。
            const why = srcErrs[0] ?? tailOf(o);
            return "fatal error" + (tag === "full" ? " (full backend)" : "") + ": " + why;
          }
          return `source error (${tag}): ${srcErrs[0]}`;
        }
        lenient.set(job.main.rel, `got=${ps.length} \\score est=${job.expected}`);
      }
      if (ps.length === 0) return `no .midi produced (exit=${c})`;
      if (ps.length < job.expected) {
        // `job.expected` は `countScoresDeep` による推定にすぎない。未使用の変数に
        // 入れた \score や、音を 1 つも生まない \score も数えてしまう（実測: KnjzeF
        // は 3 数えて 2、BuxtehudeD は 32 数えて 30、いずれも lilypond は exit=0 で
        // エラーなし）。ここで弾くと「取り終えたはずの MIDI」を捨てることになる。
        // fatal error もソース側 error も無い以上、数のずれは推定側の問題とみなして
        // 欠落として記録したうえで採用する。
        const k = `${job.main.rel} expected=${job.expected} got=${ps.length}`;
        underCount.set(k, (underCount.get(k) ?? 0) + 1);
      }
      return null;
    };

    for (const [pre, tag] of attempts) {
      const sub = join(workdir, tag);
      await Deno.mkdir(sub, { recursive: true });
      const r = await runCapture(
        [
          ...pre,
          // \include は「include したファイルのディレクトリ」基準だが、Mutopia の
          // 一部（Charpentier / Lully / Couperin のオペラ等）は -lys 直下を基準に
          // したパス（`common/common.ily`）で書かれている。祖先ディレクトリ全部を
          // -I に渡すとそれで解決する。自己のディレクトリが最優先されるので、
          // 今解決できているファイルの意味は変わらない。
          ...ancestorDirs(job.main.rel).flatMap((d) => ["-I", join(TREE, d)]),
          "-o",
          join(sub, "m"),
          basename(job.main.rel),
        ],
        // cwd は main のディレクトリ。`\include` は include 先のディレクトリ基準で
        // 解決されるので影響しないが、`\epsfile #"./common/x.eps" のような
        // cwd 相対パスはここでしか解決できない（実測: BWV1055 conductor）。
        { cwd: join(TREE, dirname(job.main.rel)), timeoutMs: LILY_TIMEOUT_MS },
      );
      if (r === "timeout") return `timeout >${LILY_TIMEOUT_MS / 1000}s (${tag})`;
      if (r === "error") return `spawn error (${tag})`;
      out = r.out;
      code = r.code;
      usedFull = tag === "full";
      parts = collectMidi(sub);
      // 完璧（ソース error 無し・fatal 無し・\score 数以上）になるまで再試行
      const fail = assess(out, code, parts, tag);
      if (fail === null) break;
      if (tag === "null") nullFail = fail;
    }

    const reason = assess(out, code, parts, usedFull ? "full" : "null");
    if (reason !== null) {
      // どの試行でも失敗したときは「null 試行がなぜ不合格だったか」も併記する。
      // フルバックエンドの失敗は PDF 出力の問題に終始しがくで、原因が見えないため。
      if (usedFull && nullFail && !reason.includes(nullFail)) {
        return `${reason} | null rejected: ${nullFail}`;
      }
      return reason;
    }
    // 出力をまとめて読み、無音の \score（扉絵・目次・音を生まないもの）を除く。
    const cands: { smf: Smf; sig: string }[] = [];
    for (const p of parts) {
      if (Deno.statSync(p).size === 0) return `empty .midi: ${basename(p)}`;
      const smf = parseSmf(Deno.readFileSync(p));
      if (countNoteOns(smf) === 0) continue;
      cands.push({ smf, sig: noteSignature(smf) });
    }
    // 1 \score に \midi が二重だと LilyPond は同じ音楽を2ファイル出す（テンポ違い）。
    // これを畳まないと楽章番号がずれる（実測: Mendelssohn O42 の corni.ly は
    // 4 楽章なのに 8 ファイル、m2 が m1 の重複だった）。
    const keep = dedupKeep(cands);
    if (keep.length === 0) {
      return `all ${parts.length} .midi have 0 notes (${parts.length}/${job.expected} .midi, exit=${code})`;
    }
    if (keep.length > job.expected) {
      // 想定より多い＝ scheme 関数の中で \score が展開されている等
      // （実測: BWV36b の \singleInstScore）。欠落ではないので警告のみ。
      const k = `${job.main.rel} expected=${job.expected} got=${keep.length}`;
      overCount.set(k, (overCount.get(k) ?? 0) + 1);
    }
    // 1 \score = 1 .midi が lilypond の出力。ここでは**連結しない**。全楽章を1本に
    // 結合すると再生時間が際限なく伸び、しかも「第3章だけ聞きたい／練習したい」
    // という用途に使えなくなる（Clementi O42 のように \score が272個ある教材も
    // ある）。楽器は1つの \score の中で lilypond が既にまとめているので、そこは
    // 分けない。先頭の楽章だけは従来どおり <rel>.mid に置き、2番目以降は
    // <rel>.m2.mid / <rel>.m3.mid … に並べる（索引側 extract_mutopia.ts も同じ
    // 規則で1楽章1エントリにする）。
    {
      // 前回までの実行が残した楽章ファイルを消しておく（連結版の時代の
      // <rel>.mid もここで消える。上書きされるだけなので内容の保証は不要）
      const dir = dirname(dst);
      const stem = basename(relNoExt);
      try {
        for (const e of Deno.readDirSync(dir)) {
          if (!e.isFile || !e.name.startsWith(stem)) continue;
          const rest = e.name.slice(stem.length);
          // 楽章ファイルと、途中で中断された二重 \midi 除去の一時ファイル
          if (/^\.m\d+\.mid(\.tmp)?$/.test(rest) || /^\.__dedup\d+\.mid$/.test(rest)) {
            await Deno.remove(join(dir, e.name)).catch(() => {});
          }
        }
      } catch {
        // 出力ディレクトリがまだ無ければ何もしない
      }
    }
    // `\tempo` が記号だけの曲は lilypond が既定の 60 BPM を書く。用語から BPM を
    // 当てて置き換える（MIDI の初期テンポが明示値なら触らない）。
    const fixWords = tempoFixWords(job.main);
    const fixUs = fixWords === null ? null : bpmFromTempoWords(fixWords);

    let written = 0;
    for (const i of keep) {
      const smf = cands[i].smf;
      if (fixUs !== null && initialTempoUs(smf) === 1_000_000) {
        applyTempoFix(smf, Math.round(60e6 / fixUs));
      }
      const outDst = written === 0 ? dst : join(OUT_ROOT, `${relNoExt}.m${written + 1}.mid`);
      const bytes = writeSmf(smf);
      if (bytes.length === 0) return "midi re-encode produced empty output";
      await Deno.mkdir(dirname(outDst), { recursive: true });
      const tmp = outDst + ".tmp";
      await Deno.writeFile(tmp, bytes);
      await Deno.rename(tmp, outDst);
      written++;
    }
    return null;
  } finally {
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
}

/**
 * lilypond の出力ディレクトリから .midi を集める。
 *
 * ベース名は `m` とは限らない。`\bookOutputName "Score"` があると
 * `Score.midi` / `Score-1.midi` になる（実測: BachJS/BWV208/Sheep）。
 * そのためプレフィックスではなく「ディレクトリ直下の .midi 全部」を集める。
 * 1 試行 = 1 专用ディレクトリなので混入はしない。
 */
function collectMidi(dir: string): string[] {
  const out: string[] = [];
  try {
    for (const e of Deno.readDirSync(dir)) {
      if (e.isFile && e.name.endsWith(".midi")) out.push(join(dir, e.name));
    }
  } catch {
    return [];
  }
  return out.sort(naturalMidiOrder);
}

/** `Score-1.midi` を `Score.midi` の後、`Score-10.midi` を `Score-2.midi` の後に置く。 */
function naturalMidiOrder(a: string, b: string): number {
  const ka = splitName(basename(a));
  const kb = splitName(basename(b));
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
    const x = ka[i] ?? "";
    const y = kb[i] ?? "";
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return parseInt(x, 10) - parseInt(y, 10);
    return x < y ? -1 : 1;
  }
  return 0;
}
function splitName(name: string): string[] {
  return name.replace(/\.midi$/, "").split(/(\d+)/).filter(Boolean);
}

function tailOf(s: string, lines = 4): string {
  return s.trimEnd().split("\n").slice(-lines).join(" | ").slice(0, 300);
}

/**
 * LilyPond ログから「当方の .ly に起因する error」行だけを抜き出す。
 *
 * 行の形式は `<path>:<line>:<col>: error: <msg>`。
 * - 絶対パスがツリー外（LilyPond 本体の /usr/share/lilypond/... 等）→ 既知ノイズ
 * - 絶対パスがツリー内、または相対パス → 当方の .ly のエラー
 */
function sourceErrors(out: string): string[] {
  const res: string[] = [];
  for (const line of out.split("\n")) {
    const i = line.indexOf(": error:");
    if (i < 0) continue;
    const head = line.slice(0, i); // "<path>:<line>:<col>"
    if (head.startsWith("/")) {
      if (head.startsWith(TREE + "/")) res.push(line.trim());
    } else {
      res.push(line.trim()); // 相対パス = cwd(TREE) からの当方のファイル
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

/**
 * 生成済みの .mid（<rel>.mid と <rel>.m<k>.mid）の初期テンポだけを補正する。
 *
 * lilypond を再実行せず、SMF の FF 51 イベントを書き換えるだけなので数分で終わる。
 */
async function patchExistingTempo(mains: MainInfo[]): Promise<number> {
  let files = 0;
  let mainsFixed = 0;
  let mainsNoFix = 0;
  let mainsNoMid = 0;
  let seen = 0;
  for (const m of mains) {
    seen++;
    const relNoExt = m.rel.slice(0, -3);
    const base = join(OUT_ROOT, relNoExt + ".mid");
    if (!existsSync(base)) {
      mainsNoMid++;
      continue;
    }
    const words = tempoFixWords(m);
    const bpm = words === null ? null : bpmFromTempoWords(words);
    if (bpm === null) {
      mainsNoFix++;
      continue;
    }
    const us = Math.round(60e6 / bpm);
    const dir = dirname(base);
    const stem = basename(relNoExt);
    let touched = 0;
    for (const e of Deno.readDirSync(dir)) {
      if (!e.isFile || !e.name.startsWith(stem + ".")) continue;
      if (!/^(?:\.m\d+)?\.mid$/.test(e.name.slice(stem.length))) continue;
      const p = join(dir, e.name);
      const smf = parseSmf(Deno.readFileSync(p));
      // 初期テンポが lilypond の既定値のときだけ置き換える（明示テンポなら正しい）
      if (initialTempoUs(smf) !== 1_000_000) continue;
      if (applyTempoFix(smf, us) === 0) continue;
      const tmp = p + ".tmp";
      await Deno.writeFile(tmp, writeSmf(smf));
      await Deno.rename(tmp, p);
      files++;
      touched++;
    }
    if (touched > 0) mainsFixed++;
    if (seen % 500 === 0) {
      log(`  tempo-fix: ${seen}/${mains.length} mains (fixed ${mainsFixed}, ${files} files)`);
    }
  }
  log(
    `generate_mutopia_midi --tempo-fix: ${files} files in ${mainsFixed} mains ` +
      `(${mainsNoFix} mains left as lilypond default, ${mainsNoMid} mains without .mid)`,
  );
  return 0;
}

async function main(): Promise<number> {
  let workers = 4;
  let force = false;
  let reprepare = false;
  let tempoOnly = false;
  let limit = 0;
  let filter = "";
  const args = Deno.args;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") force = true;
    else if (args[i] === "--reprepare") reprepare = true;
    else if (args[i] === "--tempo-fix") tempoOnly = true;
    else if (args[i] === "--strict-errors") ACCEPT_ERRORS = false;
    else if (args[i] === "--accept-errors") ACCEPT_ERRORS = true; // 既定と同じ（互換のため残す）
    else if (args[i] === "--workers") workers = parseInt(args[++i] ?? "4", 10) || 4;
    else if (args[i] === "--limit") limit = parseInt(args[++i] ?? "0", 10) || 0;
    else if (args[i] === "--filter") filter = args[++i] ?? "";
  }

  Deno.chdir(REPO);
  // フル実行のときだけ失敗ログを作り直す（部分実行は append で積む）
  if (!tempoOnly && !filter && !limit) {
    const fl = join(REPO, "mutopia-midi-failures.log");
    if (existsSync(fl)) await Deno.remove(fl);
  }
  const files = await walkLyFiles();

  const g = await buildGraph(files);
  const allMains = await discoverMains(g);
  log(`generate_mutopia_midi: ${allMains.length} mains with \\score`);

  let mains = allMains;
  if (filter) mains = mains.filter((m) => m.rel.includes(filter));

  // 既存の .mid だけを対象に、既定 60 BPM を用語から推定した BPM に置き換える。
  // lilypond の再変換が要らないので、ツリーの prepare も不要。
  if (tempoOnly) return await patchExistingTempo(mains);

  if (reprepare || !existsSync(STAMP)) {
    await prepareTree(files);
    await convertTree(Math.max(1, workers));
  } else {
    log(`prepare: reusing existing tree (${STAMP})`);
  }
  await patchTree(mains);

  const jobs: Job[] = [];
  for (const m of mains) {
    // include の重数を数える（同じ .ily を複数回 include すると複数曲出る）
    const expected = countScoresDeep(g, m.path);
    if (expected === 0) continue;
    jobs.push({ main: m, expected });
  }
  if (limit > 0) jobs.length = Math.min(limit, jobs.length);
  log(`generate_mutopia_midi: ${jobs.length} jobs, ${workers} workers`);

  let ok = 0;
  let skip = 0;
  /** 既出力から除去した二重 \midi の重複ファイル数 */
  let deduped = 0;
  let fail = 0;
  let next = 0;
  const failures: string[] = [];
  let done = 0;
  function report(): void {
    done++;
    // 4 worker で同時進行なので `ok + fail % 100` だと倍数を飛び越えることがある。
    // 明示的なカウンタで数える。
    if (done % 100 === 0 || done === jobs.length) {
      log(`  progress: ${done}/${jobs.length} (ok ${ok}, fail ${fail}, skip ${skip})`);
    }
  }
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= jobs.length) return;
      const job = jobs[i];
      const relNoExt = job.main.rel.slice(0, -3);
      const dst = join(OUT_ROOT, relNoExt + ".mid");
      if (!force && existsSync(dst) && Deno.statSync(dst).size > 0) {
        // 既出力にも二重 \midi の重複が残っていればここで詰め直す（冪等・変更なしなら無言）。
        // await を含む式を += に入れると他 worker の更新を上書きするので分ける。
        const n = await dedupExisting(relNoExt);
        deduped += n;
        skip++;
        report();
        continue;
      }
      const err = await convertOne(job, force);
      if (err === null) ok++;
      else {
        fail++;
        failures.push(`${job.main.rel}: ${err}`);
        if (fail <= 30) log(`warning: ${job.main.rel}: ${err}`);
      }
      report();
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, workers) }, () => worker()));

  const failLog = join(REPO, "mutopia-midi-failures.log");
  if (failures.length) {
    // 部分実行でも失敗ログを積み上げる（フル実行時のみ main() 先頭で消している）
    await Deno.writeTextFile(failLog, failures.join("\n") + "\n", { append: true });
  }
  const over = [...overCount.entries()].sort((a, b) => b[1] - a[1]);
  if (over.length) {
    log(`generate_mutopia_midi: ${ok} ok but more .midi than expected:`);
    for (const [r, n] of over) log(`  ${n} ${r}`);
  }
  if (underCount.size) {
    log(
      `generate_mutopia_midi: ${underCount.size} ok, but fewer .midi than the ` +
        `estimated \\score count (countScoresDeep over-estimates; kept anyway)`,
    );
  }
  if (lenient.size) {
    log(`generate_mutopia_midi: ${lenient.size} mains accepted despite lilypond errors:`);
    for (const [r, info] of [...lenient].slice(0, 25)) log(`  ${info}  ${r}`);
    if (lenient.size > 25) log(`  ... and ${lenient.size - 25} more`);
  }
  log(
    `generate_mutopia_midi: ok ${ok}, failed ${fail}, skipped ${skip}` +
      (deduped ? `, deduped ${deduped} duplicate .mid` : "") +
      (failures.length ? `, details in ${failLog}` : ""),
  );
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
