#!/usr/bin/env -S deno run -A
/** build_humdrum_polish.ts — humdrum 形式の NIFC コーパスを取り込む。
 *   （`--collection` で対象を選ぶ。既定は humdrum-polish-scores）
 *
 *   コーパス A: https://github.com/pl-wnifc/humdrum-polish-scores
 *            （Heritage of Polish Music in Open Access / Narodowy Instytut
 *              Fryderyka Chopina、polishscores.org）
 *   形式: Humdrum **kern、8,918 曲（RISM シグルム別の図書館ごとに 1 ディレクトリ）
 *   ライセンス: CC-BY-4.0（転写物。原資料スキャンは各図書館の所蔵）
 *
 *   コーパス B: https://github.com/pl-wnifc/humdrum-chopin-first-editions
 *            （First Editions of Fryderyk Chopin's Music / Chopin Institute、
 *              chopinscores.org）
 *   形式: Humdrum **kern、512 曲（kern/ がリポジトリ直下のフラット構造、全曲ショパン作）
 *   ライセンス: CC-BY-4.0（帰属は LICENSE.txt の先頭 5 行。コレクションの
 *              maintainer / web / license・mxl の <rights>・本 README で示す）
 *
 * 上流は「外交的版」（原資料の誤りをそのまま保持し、sic 訂正を LO:SIC に持つ）で
 * 配布している。polish の上流 README の makeMidi と同じ手順で変換する
 * （chopin-first-editions の上流 Makefile は hum2mid 経由だが、本ビルドは両
 * コーパスを同じ工程に揃える）:
 *
 *   1. `sic -s`            … sic 訂正を適用（humlib）
 *   2. `shed -ke '…'`      … rep / tremolo spine の除去・`**kernyy` → `**kern`（humlib）
 *   3. `verovio --stdin -t midi` … MIDI 化（verovio）
 *   4. `hum2xml`           … MusicXML 化（humextra）
 *
 * 注意: sic 訂正後のデータは hum2xml（humextra）が古い humdrum パーサのため
 * 一部の曲でリズム整合エラーを出す。変換に失敗した曲は 4 段階で作り直す
 * （sic 訂正版 → sanitizeKern による壊れトークン修復版 → 外交的版（元データ）→
 * 外交的版＋壊れトークン修復。README の humdrum 節参照。polish 実績は
 * .mxl 欠落 0・.mid 8,917/8,918（残 1 曲は時系列修復不能で mxl-only））。
 *
 * 索引の born / died は各ファイルの `!!!CDT`（例 `~1550-~1615`）から取り出す。
 * `build.js` の生没年ゲート（filterCopyright）がそのまま効くので、没年が 1926 年
 * 以降の作曲者（Paderewski 1941 没など）は索引から外れる。CDT が空の曲
 * （Anonim = 無名が大半）は生没年なし＝上流の宣言に従って残す。
 * chopin-first-editions は源に CDT / YEC / YEM が無いのでコレクション設定から
 * 代入する（生没年 1810-1849＝全件ゲート通過、<rights> は LICENSE.txt 相当）。
 *
 * 生成済みの .mid / .mxl はスキップする（冪等）。--force で作り直す。
 *
 * 使い方:
 *   deno run -A tools/build_humdrum_polish.ts [--collection <id>]
 *       [--workers N] [--force] [--limit N] [--offset N] [--no-index] [--index-only]
 *
 *   --offset N / --no-index: 大規模な --force 再変換を短いチャンクに分割するための
 *   オプション（長時間プロセスが環境に殺される場合の分割実行用）。jobs は outRel
 *   ソート済みなので --offset N は先頭 N 件を飛ばして続きから処理する。--no-index は
 *   索引と失敗ログの書出しを止め（チャンク実行が途中で落ちても索引が壊れない）、
 *   修復版レジストリだけはチャンクごとに累積書出しする。仕上げに --index-only で
 *   索引だけを確定させる（ヘッダ＋ファイル在否から再構成。変換・検証はしない。
 *   各チャンクが自スライスの変換・検証を済ませているため全量再検証は不要。失敗ログは
 *   通常の全量実行が担い、チャンク実行中は既存ログを温存する）。
 *
 * 品質の担保:
 *   - 音の出ない MIDI は残さず索引にも載せない（humdrum-failures-<collection>.log 参照）。
 *   - フォールバックで作った .mid / .mxl（壊れトークン修復・外交的版・時系列修復）は
 *     humdrum-rescued-<collection>.log に「ファイル<TAB>mid|mxl<TAB>段階<TAB>理由」で
 *     曲ごとに記録する（冪等・累積。「このファイルは修復版か」を grep で即照合できる）。
 *     スキップした曲は前回の記録を引き継ぐので、欠落させるには --force 全量再変換が必要。
 *     履歴としてコミット対象。
 *   - mxl と MIDI の突合検査: MusicXML の実音ノート数が MIDI の note-on 数を
 *     `×1.6 + 100 音超` 上回る曲は verovio が途中で切れているとみなし、.mid を
 *     削除して索引から外す（正常曲の実測は中央値 1.00・95% 点 1.03）。
 *     コーパスの `!!ignore` 注記で後半が変換対象外の 14 曲は設計どおり短い
 *     MIDI になるので検査対象外。
 *   - 変換が落ちた曲は sanitizeKern（壊れトークンの修復版）で作り直す
 *     （下記参照。救済できた曲は同じ検証基準を通したうえで採用）。
 *   - MIDI に失敗しても .mxl が在れば .mxl-only のエントリとして索引に残す
 *     （build.js / annotation.js が mxl 樹に注釈なしで載せてくれる）。
 */

import { existsSync } from "@std/fs";
import { basename, dirname, join, relative } from "@std/path";
import AdmZip from "adm-zip";
import { Buffer } from "node:buffer";
import { countNoteOns, parseSmf } from "./smf.ts";

/** コレクションごとの差分（1 プロセス = 1 コレクション、main() で選ぶ）。 */
interface CollectionCfg {
  /** .krn の配置。"siglum" = vendor/<id>/<siglum>/kern/、"flat" = vendor/<id>/kern/ */
  layout: "siglum" | "flat";
  /** 源に `!!!CDT` が無い場合に代入する生没年（著作権ゲート・表示の両方に効く） */
  cdt?: string;
  /** 源に `!!!YEC` / `!!!YEM` が無い場合に mxl の `<rights>` へ注入する帰属表示 */
  yec?: string;
  yem?: string;
  /** `!!!COM` の表記ゆれを正規化する（単一作曲者のコーパス用） */
  fixCom?: (com: string) => string;
  /** 題名に `!!!OPS`（Op. n）を添える */
  ops?: boolean;
  /** データの後ろに続く末尾参照ブロック（Humdrum 仕様）も読む。
   * chopin の `rism-permalink` はすべてここにある。polish は先頭ブロックのみの
   * 現行仕様を維持する（既存索引の内容を変えるため）。 */
  tailRefs?: boolean;
}

const COLLECTIONS: Record<string, CollectionCfg> = {
  "humdrum-polish-scores": { layout: "siglum" },
  // Chopin Institute（NIFC）のショパン初版コーパス。全 512 曲がショパン作で、
  // 源に CDT / YEC / YEM / URL-scan が無く（生没年の無いエントリは著作権ゲートの
  // 対象にならない＝実害を避けるため必須の代入）、COM 表記は 11 種類に揺れる。
  "humdrum-chopin-first-editions": {
    layout: "flat",
    cdt: "1810-1849",
    yec: "Copyright 2017-2021 The Fryderyk Chopin Institute",
    yem: "CC-BY-4.0",
    // "Chopipn"（typo）・"F. Chopin"・"[Chopin, Fryderyk]" 等を正規化。
    fixCom: (com) => (/chop/i.test(com) ? "Chopin, Fryderyk" : com),
    ops: true,
    tailRefs: true,
  },
};

const DEFAULT_COLLECTION = "humdrum-polish-scores";
/** 以下 3 つは main() の --collection 解析で切り替わる。 */
let COLLECTION = DEFAULT_COLLECTION;
let SRC = join("vendor", COLLECTION);
let FAILURE_LOG = `humdrum-failures-${COLLECTION}.log`;
let RESCUE_LOG = `humdrum-rescued-${COLLECTION}.log`;
let cfg: CollectionCfg = COLLECTIONS[DEFAULT_COLLECTION];
const TMP = join("vendor", ".humdrum-tmp");
const MXL_MIME = "application/vnd.recordare.musicxml";
const CONVERT_TIMEOUT_MS = 300_000;
/** 上流 makeMidi と同じ修飾（rep/tremolo spine の除去と **kernyy の修正）。 */
const SHED_ARGS = ["-ke", "s/^(rep|tremolo)$//I; s/yy//g"];

interface HumTools {
  sic: string;
  shed: string;
  hum2xml: string;
  /** null = MIDI を生成できない（mxl のみ作る）。 */
  verovio: string | null;
  /** verovio のリソース（fonts/options）。無いと verovio は起動できない。 */
  verovioData: string | null;
}

/** 外部ツールの所在。vendor/ のビルド成果物を優先し、無ければ PATH に任せる。 */
async function findTools(): Promise<HumTools> {
  const candidates: [string, string[]][] = [
    ["sic", [join("vendor", "humlib", "bin", "sic"), "sic"]],
    ["shed", [join("vendor", "humlib", "bin", "shed"), "shed"]],
    ["hum2xml", [join("vendor", "humextra", "bin", "hum2xml"), "hum2xml"]],
    ["verovio", [join("vendor", "verovio", "build", "verovio"), "verovio"]],
  ];
  const found: Record<string, string | null> = {};
  for (const [key, paths] of candidates) {
    found[key] = null;
    for (const p of paths) {
      if (p.includes("/") ? existsSync(p) : await which(p)) {
        found[key] = p;
        break;
      }
    }
  }
  return {
    sic: found.sic!,
    shed: found.shed!,
    hum2xml: found.hum2xml!,
    verovio: found.verovio,
    // verovio はリソース（fonts/options）が無いと起動できない。vendor の
    // ビルド成果物を使う場合は同梱の data/ を渡す。PATH の verovio なら
    // インストール済みのリソースが既定で効くので触らない。
    verovioData: found.verovio?.startsWith("vendor/") &&
        existsSync(join("vendor", "verovio", "data"))
      ? join("vendor", "verovio", "data")
      : null,
  };
}

async function which(cmd: string): Promise<boolean> {
  try {
    const out = await new Deno.Command("sh", {
      args: ["-c", `command -v ${cmd}`],
      stdout: "null",
      stderr: "null",
    }).output();
    return out.code === 0;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// ヘッダ（参照レコード）の読み出し
// ---------------------------------------------------------------------------

interface Header {
  com: string;
  cdt: string;
  gtl: string;
  ptl: string;
  otl: string;
  omv: string;
  agn: string;
  ops: string;
  pdt: string;
  urlScan: string;
  rism: string;
  rismParent: string;
  yec: string;
  yem: string;
  enc: string;
  eed: string;
}

/** `!!!KEY: value` を読む（ヘッダは最初の非 `!` 行で終わり）。 */
function readHeader(text: string): Header {
  const h: Header = {
    com: "",
    cdt: "",
    gtl: "",
    ptl: "",
    otl: "",
    omv: "",
    agn: "",
    ops: "",
    pdt: "",
    urlScan: "",
    rism: "",
    rismParent: "",
    yec: "",
    yem: "",
    enc: "",
    eed: "",
  };
  const map: Record<string, keyof Header> = {
    "COM": "com",
    "CDT": "cdt",
    "GTL": "gtl",
    "PTL": "ptl",
    "OTL": "otl",
    "OMV": "omv",
    "AGN": "agn",
    "OPS": "ops",
    "PDT": "pdt",
    "URL-scan": "urlScan",
    "rism-permalink": "rism",
    "rism-parent-permalink": "rismParent",
    "YEC": "yec",
    "YEM": "yem",
    "ENC": "enc",
    "EED": "eed",
  };
  for (const line of text.split("\n").slice(0, 400)) {
    if (!line.startsWith("!")) break;
    const m = line.match(/^!!!([^:]+):\s?(.*)$/);
    if (!m) continue;
    const key = map[m[1]];
    if (key && !h[key]) h[key] = m[2].trim();
  }
  // 末尾参照ブロック（データの後に !!! 行が続く書式）を末尾から読む。
  // chopin の rism-permalink はすべてここにある（先頭ブロックには無い）。
  // 合間の `!!` グローバル注記（例 `!!title: …`）は素通りし、非 `!` 行で断念する。
  if (cfg.tailRefs) {
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (line.trim() === "") continue; // 末尾・ブロック前後の空行
      if (!line.startsWith("!")) break; // データ行（トークン行）
      if (!line.startsWith("!!!")) continue; // !! 注記や単一 ! は無視
      const m = line.match(/^!!!([^:]+):\s?(.*)$/);
      if (!m) continue;
      const key = map[m[1]];
      if (key && !h[key]) h[key] = m[2].trim();
    }
  }
  return h;
}

/** `!!!CDT: ~1550-~1615` / `1532/1533-1585/08/30` / `-1752/02/17` などから生没年を取る。
 *  `<` `<=` `~` `?` は無視し、各側の最初の 4 桁を年として扱う。 */
function parseCdt(cdt: string): { born?: string; died?: string } {
  const t = cdt.trim();
  if (!t) return {};
  const i = t.indexOf("-");
  const left = i >= 0 ? t.slice(0, i) : t;
  const right = i >= 0 ? t.slice(i + 1) : "";
  const year = (s: string) => s.match(/\d{4}/)?.[0];
  return { born: year(left), died: year(right) };
}

/** `Zieleński, Mikołaj` → `Mikołaj Zieleński`（サイトの表示慣習 First Last に揃える）。 */
function displayName(com: string): string {
  const i = com.indexOf(",");
  if (i < 0) return com.trim();
  return `${com.slice(i + 1).trim()} ${com.slice(0, i).trim()}`.trim();
}

/** `Communiones totius anni` + `052` + `In Epiphania Domini/…` → `… (52). …`
 *  OTL が既に楽章番号で始まる場合（`II. Romance` など）は OMV の重複付けを避ける。 */
function composeTitle(gtl: string, otl: string, omv: string): string {
  const mv = omv ? omv.replace(/^0+(?=\d)/, "") : "";
  const base = otl || gtl;
  const redundant = mv
    ? new RegExp(`^(?:${mv}|[IVXLCDM]+|\\d+)[.)]`, "i").test(base)
    : false;
  if (gtl && otl && gtl !== otl) {
    return mv && !redundant ? `${gtl} (${mv}). ${otl}` : `${gtl}. ${otl}`;
  }
  return mv && !redundant ? `${base} (${mv})` : base;
}

/** `https://…?ref=desc @EN{Scan on …}` → URL 部分だけ。 */
function scanUrl(urlScan: string): string {
  const m = urlScan.match(/https?:\/\/\S+/);
  return m ? m[0] : "";
}

/** 題名の整形: タイトルページの改行記号 `|`（`| VARIÉ | pour le | …` など）と
 * 連続空白を畳む。PTL 末尾の `.` と組み合わせで二重になった `..` も `.` に畳む
 * （polish に該当表記は無い＝索引 0 件で 4 件の `...` は省略記号として温存、
 * chopin の `|` は 123 曲・`..` 結合は 32 曲が対象）。 */
function tidyTitle(s: string): string {
  return s.replace(/\s*\|\s*/g, " ")
    .replace(/\s+/g, " ")
    .replace(/(?<!\.)\.\.(?=\s)/g, ".")
    .trim();
}

/** 索引・mxl 共通の題名。GTL が無いコーパスは PTL（親題）を前段に流用し、
 * コレクション設定が許すときだけ OPS（Op. n、既に題名に入っている曲は重複させない）
 * を添える。題名が無ければ AGN（楽曲種別）で代える
 * （chopin-first-editions の 5 曲が該当。polish に空題名は無い）。 */
function titleFor(h: Header): string {
  const base = tidyTitle(composeTitle(h.gtl || h.ptl, h.otl, h.omv));
  const ops = cfg.ops && h.ops && !/(^|\s)op\./i.test(base)
    ? ` (${h.ops.replace(/^op\./i, "Op.")})`
    : "";
  if (base) return base + ops;
  if (h.agn) return ops ? `${h.agn}${ops}` : h.agn;
  return "";
}

// ---------------------------------------------------------------------------
// 変換
// ---------------------------------------------------------------------------

interface Job {
  src: string;
  outRel: string;
  mid: string;
  mxl: string;
  header: Header;
  /** 源に `!!ignore` 注記があるか（〜`!!Xignore` まで、または以降を変換対象外にする
   * コーパス側の注記。verovio はその区間を鳴らさない＝設計どおりの短い MIDI になる）。 */
  hasIgnore: boolean;
}

/** `!!ignore` ～ `!!Xignore` のような行全体の注記（verovio の ignore 指示）。 */
function hasIgnoreDirective(text: string): boolean {
  return /(^|\n)!!ignore(\r?\n|$)/.test(text);
}

function jobs(): Job[] {
  const out: Job[] = [];
  // .krn の置き場所はコーパスごとに違う（polish: <siglum>/kern/、chopin: 直下の kern/）。
  const roots: string[] = [];
  if (cfg.layout === "flat") {
    roots.push(join(SRC, "kern"));
  } else {
    for (const entry of Deno.readDirSync(SRC)) {
      if (!entry.isDirectory) continue;
      if (existsSync(join(SRC, entry.name, "kern"))) {
        roots.push(join(SRC, entry.name, "kern"));
      }
    }
  }
  for (const dir of roots) {
    if (!existsSync(dir)) continue;
    for (const f of Deno.readDirSync(dir)) {
      if (!f.isFile || !f.name.endsWith(".krn")) continue;
      const src = join(dir, f.name);
      // outRel はシグルム階層を保ったまま kern/ だけ抜く
      // （polish: <siglum>/<basename>、chopin: <basename>）。
      const outRel = relative(SRC, src).replace(/\.krn$/, "").replace(
        /(^|\/)kern\//,
        "$1",
      );
      const text = Deno.readTextFileSync(src);
      const header = readHeader(text);
      // 源に無い必須メタデータはコレクション設定から補う（chopin-first-editions の
      // CDT = 生没年、YEC/YEM = mxl の <rights> 帰属表示）。
      if (cfg.cdt && !header.cdt) header.cdt = cfg.cdt;
      if (cfg.yec && !header.yec) header.yec = cfg.yec;
      if (cfg.yem && !header.yem) header.yem = cfg.yem;
      if (cfg.fixCom) header.com = cfg.fixCom(header.com);
      out.push({
        src,
        outRel,
        mid: join("docs", "mid", COLLECTION, `${outRel}.mid`),
        mxl: join("docs", "mxl", COLLECTION, `${outRel}.mxl`),
        header,
        hasIgnore: hasIgnoreDirective(text),
      });
    }
  }
  return out.sort((a, b) => a.outRel.localeCompare(b.outRel));
}

async function run(
  cmd: string[],
  opts: { stdin?: string; timeoutMs: number },
): Promise<{ code: number; out: string; err: string } | "timeout"> {
  try {
    const child = new Deno.Command(cmd[0], {
      args: cmd.slice(1),
      stdin: opts.stdin === undefined ? "null" : "piped",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(opts.timeoutMs),
    }).spawn();
    // stdout/stderr は先に読み始める（パイプの枯渇待ちで詰まらないように）。
    const outP = new Response(child.stdout).text();
    const errP = new Response(child.stderr).text();
    const feed = (async () => {
      if (opts.stdin === undefined) return;
      try {
        const w = child.stdin.getWriter();
        await w.write(new TextEncoder().encode(opts.stdin));
        await w.close();
      } catch {
        // 子プロセスが入力を受け切る前に終了した（BrokenPipe 等）。
        // その場合は終了コードと出力で成否を判定する。
      }
    })();
    const status = await child.status;
    await feed;
    return { code: status.code, out: await outP, err: await errP };
  } catch {
    return "timeout";
  }
}

/** sic → shed を通した訂正版テキストを作る。 */
export async function correctedKern(
  tools: HumTools,
  src: string,
): Promise<string | null> {
  const sic = await run([tools.sic, "-s", src], {
    timeoutMs: CONVERT_TIMEOUT_MS,
  });
  if (sic === "timeout" || sic.code !== 0) return null;
  const shed = await run([tools.shed, ...SHED_ARGS], {
    stdin: sic.out,
    timeoutMs: CONVERT_TIMEOUT_MS,
  });
  if (shed === "timeout" || shed.code !== 0) return null;
  return shed.out;
}

/** 変換が落ちた曲用の修復版テキストを作る（変換失敗時のフォールバック）。
 *
 * コーパスには人手転写由来の僅かな壊れトークンが混入している。そのままでは
 * hum2xml が音名変換に失敗して exit(1)（`Error: unreasonable octave value`）、
 * verovio はセグフォルト（exit=139）や無音 MIDI になる。
 *
 *   - 音名も `r`（休符）も持たないサブトークン（`2.` `1/` `4\` `pp` など）:
 *     デュレーションだけのトークンは「`r` の付け忘れ休符」と判断して `r` を
 *     先頭デュレーションの後ろに挿入する。スペース区切りのコード（和音）は
 *     サブトークンごとに処理する（hum2xml もサブトークン単位で変換するので）。
 *     末尾スペース・連続スペースが作る空サブトークンも除去する。
 *   - `|:` の無い `:|`（反復開始未対応の反復終了バーライン）: verovio が
 *     反復の対応付けでセグフォルトする。`opts.repeats` で反復記号を全部
 *     平坦化する（MIDI は一巡になり、展開なし＝mxl との突合検査とも整合）。
 *   - `*>` セクション記号（`*>A` / 展開表 `*>[A.A]`）: verovio の ExpansionMap
 *     が解決に失敗すると MIDI が空（note-on 0）か途中で切れる。`opts.sections`
 *     でセクション指定を平坦化する（書き出しどおりの一巡再生になる）。
 *
 * spine の構造（`*^` / `*-` / `*v` / `*x`）を追跡して **kern 列だけを対象にする
 * （**fing の指番号 `1`〜`5` などを壊さないため）。対象トークンが無ければ
 * 元テキストと同一の文字列を返す。 */
export function sanitizeKern(
  text: string,
  opts: { repeats: boolean; sections: boolean },
): string {
  const out: string[] = [];
  let spines: string[] = [];

  const fixSubtokens = (field: string): string => {
    // 末尾スペースや連続スペースは空の和音サブトークンになり、verovio が
    // セグフォルトする（hum2xml も同様に落とす）ので除去する。
    // `yy`（編集訂正マーカー）は上流 makeMidi の shed（s/yy//g）と同じく
    // 除去する。独立した `yy` サブトークンは音名もリズムも持たないので
    // 落とし、結合形（例: `16ff#yy`）は `yy` のみ削除する。hum2xml は
    // `yy` を音名変換できず exit(1)（`Error: unreasonable octave value`）。
    const parts = field.split(" ")
      .map((p) => p.replaceAll("yy", ""))
      .filter((p) => p !== "");
    if (parts.length === 0) return ".";
    for (let k = 0; k < parts.length; k++) {
      // `./` `.\` など、音名もリズムも持たず null と beam/sustain マーカー
      // だけの壊れた null トークンはクリーンな null `.` に正規化する。
      // (humextra は `./` を duration 0 の実イベントとして拾い、running
      //  status と衝突して rhythm error を出す)
      if (/^[.\-\\/|()<>^]+$/.test(parts[k])) {
        parts[k] = ".";
        continue;
      }
      if (!/[A-Ga-g]/.test(parts[k]) && !/[rR]/.test(parts[k])) {
        if (/[qQ]/.test(parts[k])) {
          // 音名を持たないグレースノート（例: `8q,`）。duration 0 で置かれる
          // 位置の running status と衝突して rhythm error になる。音名なし
          // ＝無音なので音楽的意味が無く、取り除いても谱面に残る情報は無い。
          parts[k] = ".";
        } else if (/\d+[^\d]\d+/.test(parts[k])) {
          // special rhythm（例: 76%3 ＝ 3/19）を含む無音名トークン。
          // r を数字の後ろに挿入すると special rhythm 正規表現
          // (\d+)[^\d](\d+) が噛まず通常リズムとして解釈され、running
          // status が分数でドリフトする。先頭に付けてリズムを保持する。
          parts[k] = `r${parts[k]}`;
        } else {
          const lead = parts[k].match(/^[0-9.]*/)?.[0] ?? "";
          parts[k] = lead !== ""
            ? `${lead}r${parts[k].slice(lead.length)}`
            : `r${parts[k]}`;
        }
      }
    }
    // 和音の中の null（`.` 化したサブトークン）は落とす
    // （null はフィールド全体の値としてのみ意味を持つ）。
    const kept = parts.length > 1 ? parts.filter((p) => p !== ".") : parts;
    return kept.length > 0 ? kept.join(" ") : ".";
  };

  const transformData = (toks: string[]): string =>
    toks.map((t, i) => {
      if (
        spines[i] !== "**kern" || t === "." || t.startsWith("!") ||
        t.startsWith("=")
      ) return t;
      return fixSubtokens(t);
    }).join("\t");

  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("!!")) {
      out.push(line);
      continue;
    }
    const toks = line.split("\t");
    if (line.startsWith("**")) {
      spines = toks;
      out.push(line);
      continue;
    }
    if (line.startsWith("*")) {
      const manip = toks.length === spines.length &&
        toks.some((t) => t === "*^" || t === "*-" || t === "*v" || t === "*x");
      if (manip) {
        const next: string[] = [];
        let i = 0;
        while (i < toks.length) {
          const t = toks[i];
          if (t === "*^") {
            next.push(spines[i], spines[i]);
            i += 1;
          } else if (t === "*v") {
            let j = i;
            while (j < toks.length && toks[j] === "*v") j++;
            next.push(spines[i]);
            i = j;
          } else if (t === "*-") {
            i += 1;
          } else if (t === "*x") {
            let j = i;
            while (j < toks.length && toks[j] === "*x") j++;
            const run = spines.slice(i, j);
            for (let k = 0; k + 1 < run.length; k += 2) {
              [run[k], run[k + 1]] = [run[k + 1], run[k]];
            }
            next.push(...run);
            i = j;
          } else {
            next.push(spines[i]);
            i += 1;
          }
        }
        spines = next;
      } else if (opts.sections) {
        // `*>A`（セクション指定）/ `*>[A.A]`（展開表）を平坦化する
        // （verovio の ExpansionMap が解決に失敗すると MIDI が空或いは切れる）。
        out.push(toks.map((t) => t.startsWith("*>") ? "*" : t).join("\t"));
        continue;
      }
      out.push(line);
      continue;
    }
    if (line.startsWith("=")) {
      // measure record。opts.repeats では反復記号を平坦化する
      // （`=3:|!` → `=3`、`=:|!` → `=`。番号は残して位置情報は保つ）。
      out.push(
        opts.repeats
          ? toks.map((t) =>
            t.startsWith("=") ? (t.match(/^=[0-9]*/) ?? ["="])[0] : t
          ).join("\t")
          : line,
      );
      continue;
    }
    // データ行（先頭スパインがローカルコメントの行も含む）
    out.push(transformData(toks));
  }
  return out.join("\n");
}

/** verovio で MIDI を作り、音が鳴ること（note-on ≥ 1）を確かめる。
 *  verovio は出力名の拡張子を .mid に寄せてくるので、作業用ファイル名も
 *  .mid で終わらせる（…mid.tmp だと …mid.mid に化ける）。 */
async function toMidi(
  tools: HumTools,
  corrected: string,
  tmpMid: string,
  dst: string,
): Promise<string | null> {
  try {
    Deno.mkdirSync(dirname(dst), { recursive: true });
    const args = ["--stdin", "-t", "midi", "-o", tmpMid];
    if (tools.verovioData) args.push("-r", tools.verovioData);
    const conv = await run([tools.verovio!, ...args], {
      stdin: corrected,
      timeoutMs: CONVERT_TIMEOUT_MS,
    });
    if (conv === "timeout") return "verovio: timed out";
    if (conv.code !== 0) {
      // stderr は改行を含むので 1 行に畳んでから使う（ログが1曲1行になる）
      const err = conv.err.replace(/\s+/g, " ").trim().slice(0, 200);
      return `verovio: exit=${conv.code} ${err}`;
    }
    if (!existsSync(tmpMid) || Deno.statSync(tmpMid).size === 0) {
      return "verovio: MIDI が空";
    }
    const { ok, error } = validateMidi(tmpMid);
    if (!ok) return error ?? "MIDI を検証できない";
    Deno.renameSync(tmpMid, dst);
    return null;
  } catch (err) {
    return String(err);
  } finally {
    try {
      Deno.removeSync(tmpMid);
    } catch { /* 生成されていない */ }
  }
}

function validateMidi(path: string): { ok: boolean; error?: string } {
  try {
    const parsed = parseSmf(Deno.readFileSync(path));
    const notes = countNoteOns(parsed);
    if (notes === 0) {
      return { ok: false, error: "note-on が 0 件（音が出ない MIDI）" };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `MIDI を解析できない: ${err}` };
  }
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** hum2xml の出力にメタデータ（作曲者・題名・ライセンス）を注入し、
 *  `*I""…` 由来のパート名の先頭クォートを落とす。 */
function postProcessXml(xml: string, job: Job): string {
  const h = job.header;
  const composer = displayName(h.com);
  const title = titleFor(h);
  const gtl = h.gtl || h.ptl;
  const movement = h.otl && gtl && gtl !== h.otl ? tidyTitle(h.otl) : "";
  const rights = [h.yec, h.yem].filter(Boolean).join(" / ");
  const insert: string[] = [];
  if (title) {
    insert.push(
      `\t<work>\n\t\t<work-title>${escapeXml(title)}</work-title>\n\t</work>`,
    );
  }
  if (movement) {
    insert.push(`\t<movement-title>${escapeXml(movement)}</movement-title>`);
  }
  const id: string[] = [];
  if (composer) {
    id.push(`\t\t<creator type="composer">${escapeXml(composer)}</creator>`);
  }
  if (rights) id.push(`\t\t<rights>${escapeXml(rights)}</rights>`);
  if (id.length) {
    insert.push(`\t<identification>\n${id.join("\n")}\n\t</identification>`);
  }
  let out = xml.replace(
    /<score-partwise[^>]*>/,
    (m) => (insert.length ? `${m}\n${insert.join("\n")}` : m),
  );
  out = out.replace(
    /<part-name>['"]+(.*?)<\/part-name>/g,
    "<part-name>$1</part-name>",
  );
  return out;
}

/** MusicXML → .mxl（MXL 仕様では先頭に非圧縮の mimetype が必須）。 */
function writeMxl(xml: string, dst: string): void {
  const tmp = dst + ".tmp";
  try {
    Deno.mkdirSync(dirname(dst), { recursive: true });
    const z = new AdmZip(undefined, { noSort: true });
    const mt = z.addFile("mimetype", Buffer.from(MXL_MIME, "utf-8"));
    mt.header.method = 0; // STORED
    z.addFile(
      "META-INF/container.xml",
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?>\n<container>\n  <rootfiles>\n    <rootfile full-path="score.xml" media-type="application/vnd.recordare.musicxml+xml"/>\n  </rootfiles>\n</container>\n`,
        "utf-8",
      ),
    );
    z.addFile("score.xml", Buffer.from(xml, "utf-8"));
    z.writeZip(tmp);
    Deno.renameSync(tmp, dst);
  } finally {
    try {
      Deno.removeSync(tmp);
    } catch { /* 生成されていない */ }
  }
}

/** MusicXML に note が 1 つ以上あることだけ確認する（mxl はベストエフォート）。 */
function hasNotes(xml: string): boolean {
  return /<note[\s>]/.test(xml);
}

// ---------------------------------------------------------------------------
// MIDI ↔ mxl の突合検査（verovio が途中で切れるケースの検出）
// ---------------------------------------------------------------------------

/** MusicXML 本文の実音ノート数（休符は数えない）。 */
function countXmlNotes(xml: string): number {
  let n = 0;
  for (const m of xml.matchAll(/<note[\s>][\s\S]*?<\/note>/g)) {
    if (m[0].includes("<pitch>")) n++;
  }
  return n;
}

/** 生成済み .mxl から実音ノート数を数える（読めなければ null）。 */
function countMxlNotes(mxlPath: string): number | null {
  try {
    const entry = new AdmZip(mxlPath).getEntry("score.xml");
    if (!entry) return null;
    return countXmlNotes(new TextDecoder().decode(entry.getData()));
  } catch {
    return null;
  }
}

/** 生成済み .mid の note-on 数（読めなければ null）。 */
function countMidiNotes(midiPath: string): number | null {
  try {
    return countNoteOns(parseSmf(Deno.readFileSync(midiPath)));
  } catch {
    return null;
  }
}

/** 生成済み .mid の再生秒数（テンポマップを辿り最後の note-on まで。
 *  読めなければ null）。 */
function midiDurationSec(midiPath: string): number | null {
  try {
    const smf = parseSmf(Deno.readFileSync(midiPath));
    const ppq = smf.division;
    if (ppq <= 0) return null;
    let lastTick = 0, tempoTick = 0, tempoSec = 0, bpm = 120;
    for (const track of smf.tracks) {
      for (const ev of track) {
        const b = ev.bytes;
        if (b[0] === 0xFF && b[1] === 0x51 && b.length >= 6) {
          // setTempo メタイベント（µs/四分音符）
          tempoSec += (ev.tick - tempoTick) / ppq * (60 / bpm);
          bpm = 60000000 / ((b[3] << 16) | (b[4] << 8) | b[5]);
          tempoTick = ev.tick;
        } else if (
          (b[0] & 0xF0) === 0x90 && b.length >= 3 && b[2] > 0 &&
          ev.tick > lastTick
        ) {
          lastTick = ev.tick;
        }
      }
    }
    return tempoSec + (lastTick - tempoTick) / ppq * (60 / bpm);
  } catch {
    return null;
  }
}

/** mxl の音数が MIDI の note-on 数を大きく上回る＝MIDI が途中で切れている。
 *  正常曲（タイ込み・リピート展開を含む）の実測は xml/midi の中央値 1.00、
 *  95% 点 1.03。切れていた曲は 2.1〜9.4 だった。リピート展開は MIDI 側を
 *  増やす方向に効くので下限側には検知をかけない。 */
const MIDI_XML_RATIO_LIMIT = 1.6;
const MIDI_XML_GAP_LIMIT = 100;

/** sic 訂正が running status を崩して verovio が作る「時系列の壊れた MIDI」
 *  （末尾に数時間〜数十時間の tail。実測 347 分、音密度 0.05〜0.6 音/秒）の
 *  検出基準。正常曲は音密度が中央値 10 音/秒前後で、30 分を超える正常曲も
 *  1.5 音/秒以上（round して difficulty 2 以上）。 */
const MIDI_ABNORMAL_SEC = 30 * 60;
const MIDI_ABNORMAL_DENSITY = 1.5;

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

interface Entry {
  title: string;
  file: string;
  composer: string;
  born: string;
  died: string;
  source: string;
  date: string;
}

async function main(): Promise<number> {
  let workers = 3;
  let force = false;
  let limit = 0;
  let offset = 0;
  let noIndex = false;
  let indexOnly = false;
  const args = Deno.args;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") force = true;
    else if (args[i] === "--workers") {
      workers = parseInt(args[++i] ?? "3", 10) || 3;
    } else if (args[i] === "--limit") {
      limit = parseInt(args[++i] ?? "0", 10) || 0;
    } else if (args[i] === "--offset") {
      offset = parseInt(args[++i] ?? "0", 10) || 0;
    } else if (args[i] === "--no-index") {
      noIndex = true;
    } else if (args[i] === "--index-only") {
      indexOnly = true;
    } else if (args[i] === "--collection") {
      const id = args[++i] ?? "";
      if (!Object.hasOwn(COLLECTIONS, id)) {
        console.error(
          `build_humdrum_polish: 未知の --collection ${id}（既知: ${
            Object.keys(COLLECTIONS).join(", ")
          }）`,
        );
        return 1;
      }
      COLLECTION = id;
      SRC = join("vendor", COLLECTION);
      FAILURE_LOG = `humdrum-failures-${COLLECTION}.log`;
      RESCUE_LOG = `humdrum-rescued-${COLLECTION}.log`;
      cfg = COLLECTIONS[id];
    }
  }

  const tools = await findTools();
  if (!existsSync(SRC)) {
    console.log(
      `build_humdrum_polish: ${SRC} が無い（git submodule update --init ${SRC} を実行してください）`,
    );
    return 0;
  }
  let work = jobs();
  if (offset > 0) work = work.slice(offset);
  if (limit > 0) work = work.slice(0, limit);
  if (work.length === 0) {
    console.log(
      `build_humdrum_polish: ${SRC}/**/kern に .krn が無い（または --offset で末尾を超えている）`,
    );
    return 0;
  }
  console.log(
    `build_humdrum_polish[${COLLECTION}]: ${work.length} 曲を変換（${SRC}${
      offset > 0 ? ` --offset ${offset}` : ""
    }）`,
  );
  if (tools.verovio === null) {
    console.log(
      "WARNING: verovio が無いので .mid を生成しません（.mxl は作ります）。\n" +
        "         vendor/verovio をビルドするか PATH に verovio を入れてください（README.md 参照）。",
    );
  }

  Deno.mkdirSync(TMP, { recursive: true });
  Deno.mkdirSync(dirname(FAILURE_LOG), { recursive: true });
  const failures: string[] = [];
  const entries: Entry[] = [];
  // 修復版レジストリ（冪等・累積）。この実行で再変換した曲は今回の結果で
  // 上書きし、スキップした曲は前回の記録を引き継ぐ。「この .mid は修復版か?」に
  // `grep <ファイル名> humdrum-rescued-*.log` で即答するための台帳。
  const rescues = new Map<string, { mid?: string; mxl?: string }>();
  if (existsSync(RESCUE_LOG)) {
    for (const line of Deno.readTextFileSync(RESCUE_LOG).split("\n")) {
      const [file, kind, stage, ...reason] = line.split("\t");
      if (!file || !stage || (kind !== "mid" && kind !== "mxl")) continue;
      rescues.set(file, {
        ...rescues.get(file),
        [kind]: `${stage}\t${reason.join("\t")}`,
      });
    }
  }
  const clearRescue = (file: string, kind: "mid" | "mxl") => {
    const r = rescues.get(file);
    if (!r) return;
    delete r[kind];
    if (!r.mid && !r.mxl) rescues.delete(file);
  };
  const noteRescue = (
    file: string,
    kind: "mid" | "mxl",
    stage: string,
    reason: string,
  ) => {
    rescues.set(file, {
      ...rescues.get(file),
      [kind]: `${stage}\t${reason.replace(/\s+/g, " ").trim().slice(0, 200)}`,
    });
  };
  let midOk = 0,
    midSkip = 0,
    midFail = 0,
    midFallback = 0,
    midRebuilt = 0,
    mxlOk = 0,
    mxlSkip = 0,
    mxlSanitized = 0,
    mxlFallback = 0,
    mxlRawSanitized = 0,
    mxlFail = 0,
    mxlOnly = 0;

  let next = 0;
  const worker = async (wid: number) => {
    const workdir = join(TMP, `w${wid}`);
    Deno.mkdirSync(workdir, { recursive: true });
    const tmpKrn = join(workdir, "score.krn");
    const tmpMidi = join(workdir, "score.mid");
    while (true) {
      const i = next++;
      if (i >= work.length) return;
      const job = work[i];
      const h = job.header;
      const cdt = parseCdt(h.cdt);
      const entry = {
        title: titleFor(h),
        composer: displayName(h.com),
        born: cdt.born ?? "",
        died: cdt.died ?? "",
        // 原資料（URL-scan）。無いコーパスは RISM の permalink を代わりに使う。
        source: scanUrl(h.urlScan) || scanUrl(h.rism) || scanUrl(h.rismParent),
        date: h.pdt,
      };
      // --index-only: 変換も検証もせず、ファイルの在否だけから索引を組み立てる。
      // チャンク分割の --force 実行時に各スライスが変換・検証済みなので、
      // 全量ノーフォース再検証（長時間になり環境の制約を超える）を省いて
      // 索引だけを確定させるためのモード。
      if (indexOnly) {
        const hasMid = existsSync(job.mid) && Deno.statSync(job.mid).size > 0;
        const hasMxl = existsSync(job.mxl) && Deno.statSync(job.mxl).size > 0;
        if (hasMid) {
          entries.push({ ...entry, file: `${COLLECTION}/${job.outRel}.mid` });
        } else if (hasMxl) {
          mxlOnly++;
          entries.push({ ...entry, file: `${COLLECTION}/${job.outRel}.mxl` });
        }
        continue;
      }
      const haveMid = !force && existsSync(job.mid) &&
        Deno.statSync(job.mid).size > 0;
      const haveMxl = !force && existsSync(job.mxl) &&
        Deno.statSync(job.mxl).size > 0;

      // sic 訂正版は MIDI と MusicXML の両方で使う（上流の makeMidi と同じ手順）。
      const needKern = (!haveMid && tools.verovio !== null) || !haveMxl;
      const corrected = needKern ? await correctedKern(tools, job.src) : null;

      // --- MIDI（ sic → shed → verovio ） ---
      let midiOk = haveMid;
      if (haveMid) {
        midSkip++;
      } else if (tools.verovio !== null) {
        clearRescue(job.outRel, "mid"); // 再変換する＝記録はこの実行の結果で確定
        if (corrected === null) {
          midFail++;
          failures.push(`${job.outRel}\tsic/shed に失敗`);
        } else {
          let err = await toMidi(tools, corrected, tmpMidi, job.mid);
          if (err !== null) {
            const primaryErr = err;
            // フォールバック: 壊れトークン（音名なし・未対応の反復バーライン・
            // *> セクション記号）を修復した版で作り直す。採用するかは通常と
            // 同じ検証（note-on ≥ 1）で決める。
            const rescued = await toMidi(
              tools,
              sanitizeKern(corrected, { repeats: true, sections: true }),
              tmpMidi,
              job.mid,
            );
            if (rescued === null) {
              midFallback++;
              noteRescue(job.outRel, "mid", "壊れトークン修復", primaryErr);
              err = null;
            }
          }
          if (err === null) {
            midOk++;
            midiOk = true;
          } else {
            midFail++;
            failures.push(`${job.outRel}\t${err}`);
            try {
              Deno.removeSync(job.mid);
            } catch { /* 生成されていない */ }
          }
        }
      }

      // --- MusicXML（ sic 版 → 失敗時は外交的版。mxl はベストエフォート） ---
      let xmlNotes: number | null = null;
      let mxlPresent = haveMxl;
      if (haveMxl) {
        mxlSkip++;
        xmlNotes = countMxlNotes(job.mxl);
      } else {
        clearRescue(job.outRel, "mxl"); // 再変換する＝記録はこの実行の結果で確定
        let xml: string | null = null;
        let sicErr = "", rawErr = "";
        if (corrected !== null) {
          Deno.writeTextFileSync(tmpKrn, corrected);
          const sicConv = await run([tools.hum2xml, tmpKrn], {
            timeoutMs: CONVERT_TIMEOUT_MS,
          });
          if (
            sicConv !== "timeout" && sicConv.code === 0 && hasNotes(sicConv.out)
          ) xml = sicConv.out;
          else {sicErr = sicConv === "timeout"
              ? "timeout"
              : (sicConv.err.trim() || `exit ${sicConv.code}`);}
        }
        if (xml === null && corrected !== null) {
          // フォールバック 1: 音名なしトークンを修復した版（`r` の付け忘れ休符など）。
          const san = sanitizeKern(corrected, {
            repeats: false,
            sections: false,
          });
          if (san !== corrected) {
            try {
              Deno.writeTextFileSync(tmpKrn, san);
              const sanConv = await run([tools.hum2xml, tmpKrn], {
                timeoutMs: CONVERT_TIMEOUT_MS,
              });
              if (
                sanConv !== "timeout" && sanConv.code === 0 &&
                hasNotes(sanConv.out)
              ) {
                xml = sanConv.out;
                mxlSanitized++;
                noteRescue(
                  job.outRel,
                  "mxl",
                  "壊れトークン修復",
                  `sic版: ${sicErr || "－"}`,
                );
              }
            } catch { /* 次に外交的版へ */ }
          }
        }
        if (xml === null) {
          // sic 訂正版は hum2xml（humextra の古い humdrum パーサ）で一部の曲が
          // リズム整合エラーを出す。そこでは外交的版（原資料どおり）で作り直す。
          try {
            Deno.writeTextFileSync(tmpKrn, Deno.readTextFileSync(job.src));
            const raw = await run([tools.hum2xml, tmpKrn], {
              timeoutMs: CONVERT_TIMEOUT_MS,
            });
            if (raw !== "timeout" && raw.code === 0 && hasNotes(raw.out)) {
              xml = raw.out;
              mxlFallback++;
              noteRescue(
                job.outRel,
                "mxl",
                "外交的版",
                `sic版: ${sicErr || "－"}`,
              );
            } else {
              rawErr = raw === "timeout"
                ? "timeout"
                : (raw.err.trim() || `exit ${raw.code}`);
            }
          } catch (err) {
            failures.push(`${job.outRel}\thum2xml: ${err}`);
          }
        }
        if (xml === null) {
          // 外交的版にも壊れトークン（`yy` 編集訂正マーカー・音名なし休符など）
          // が絡んで exit(1) する曲は、原資料のままのテキストから壊れトークン
          // だけ修復して変換する。sic 訂正が running status を崩して
          // リズム整合エラーを出す曲（訂正前は正常）もここで救済される。
          try {
            const rawText = Deno.readTextFileSync(job.src);
            const rawSan = sanitizeKern(rawText, {
              repeats: false,
              sections: false,
            });
            if (rawSan !== rawText) {
              Deno.writeTextFileSync(tmpKrn, rawSan);
              const rawSanConv = await run([tools.hum2xml, tmpKrn], {
                timeoutMs: CONVERT_TIMEOUT_MS,
              });
              if (
                rawSanConv !== "timeout" && rawSanConv.code === 0 &&
                hasNotes(rawSanConv.out)
              ) {
                xml = rawSanConv.out;
                mxlRawSanitized++;
                noteRescue(
                  job.outRel,
                  "mxl",
                  "外交的版＋壊れトークン修復",
                  `sic版: ${sicErr || "－"} / 外交的版: ${rawErr || "－"}`,
                );
              }
            }
          } catch (err) {
            failures.push(`${job.outRel}\thum2xml: ${err}`);
          }
        }
        if (xml === null) {
          mxlFail++;
          mxlPresent = false;
          failures.push(
            `${job.outRel}\thum2xml: mxl 生成不能（sic版・修復版・外交的版・外交的修復版すべて失敗）`,
          );
        } else {
          const done = postProcessXml(xml, job);
          writeMxl(done, job.mxl);
          mxlOk++;
          xmlNotes = countXmlNotes(done);
          mxlPresent = true;
        }
      }

      // --- MIDI ↔ mxl の突合検査（生成済みペアも対象＝再実行が監査を兼ねる） ---
      // コーパスの `!!ignore` 注記（verovio が以降を変換しない）がある曲は
      // 設計どおり短い MIDI になるので検査の対象外にする。
      if (midiOk && xmlNotes !== null && !job.hasIgnore) {
        // sic 訂正が running status を崩す曲は、verovio もエラーを出さずに時系列の
        // 壊れた MIDI を作る（末尾に数時間〜数十時間の tail。実測 347 分など、
        // 音密度は 1 音/秒を切る）。「30 分超 × 音密度 2 音/秒未満」を壊れとみなし、
        // 外交的版＋壊れトークン修復のテキストで作り直す。それでも直らなければ
        // MIDI は残さず mxl-only にする（動かない MIDI は索引に載せない方針）。
        const isAbnormal = (
          sec: number | null,
          notes: number | null,
        ): boolean =>
          sec !== null && notes !== null && sec > MIDI_ABNORMAL_SEC &&
          notes / sec < MIDI_ABNORMAL_DENSITY;
        let midiSec = midiDurationSec(job.mid);
        let midiNotes = countMidiNotes(job.mid);
        if (isAbnormal(midiSec, midiNotes) && tools.verovio !== null) {
          const abDesc = `${Math.round((midiSec ?? 0) / 60)} 分 / ${
            midiNotes ?? 0
          } 音`;
          const rebuilt = await toMidi(
            tools,
            sanitizeKern(Deno.readTextFileSync(job.src), {
              repeats: true,
              sections: true,
            }),
            tmpMidi,
            job.mid,
          );
          if (rebuilt === null) {
            midiSec = midiDurationSec(job.mid);
            midiNotes = countMidiNotes(job.mid);
          }
          if (rebuilt !== null || isAbnormal(midiSec, midiNotes)) {
            midiOk = false;
            midFail++;
            failures.push(
              `${job.outRel}\tmidi の時系列が異常（${
                Math.round((midiSec ?? 0) / 60)
              } 分 / ${midiNotes ?? 0} 音）` +
                (rebuilt !== null
                  ? `、再生成も失敗: ${rebuilt}`
                  : "、再生成でも解消せず"),
            );
            try {
              Deno.removeSync(job.mid);
            } catch { /* 既に無い */ }
            clearRescue(job.outRel, "mid"); // 採用版が消えた＝記録も消す
          } else {
            midRebuilt++;
            noteRescue(job.outRel, "mid", "時系列修復", abDesc);
          }
        }
        const isTruncated = (midiNotes: number | null): boolean =>
          midiNotes !== null &&
          xmlNotes > midiNotes * MIDI_XML_RATIO_LIMIT &&
          xmlNotes - midiNotes > MIDI_XML_GAP_LIMIT;
        midiNotes = countMidiNotes(job.mid);
        if (isTruncated(midiNotes)) {
          // フォールバック: *> セクション記号と反復記号を平坦化した版で作り直して
          // 再監査する（verovio の ExpansionMap 解決失敗で MIDI が途中で切れる）。
          const truncDesc = `note-on ${
            midiNotes ?? 0
          } / mxl ノート ${xmlNotes}`;
          const base = corrected ?? await correctedKern(tools, job.src);
          if (base !== null && tools.verovio !== null) {
            const err = await toMidi(
              tools,
              sanitizeKern(base, { repeats: true, sections: true }),
              tmpMidi,
              job.mid,
            );
            if (err === null) {
              const retry = countMidiNotes(job.mid);
              if (!isTruncated(retry)) {
                midiNotes = retry;
                midFallback++;
                noteRescue(
                  job.outRel,
                  "mid",
                  "突合検査:壊れトークン修復",
                  truncDesc,
                );
              }
            }
          }
        }
        if (isTruncated(midiNotes)) {
          // verovio が途中で切れている＝不完全な MIDI は索引に載せずファイルも残さない
          midiOk = false;
          midFail++;
          failures.push(
            `${job.outRel}\tmidi が不完全（note-on ${midiNotes} / mxl ノート ${xmlNotes}）`,
          );
          try {
            Deno.removeSync(job.mid);
          } catch { /* 既に無い */ }
          clearRescue(job.outRel, "mid"); // 採用版が消えた＝記録も消す
        }
      }

      if (midiOk) {
        entries.push({ ...entry, file: `${COLLECTION}/${job.outRel}.mid` });
      } else if (mxlPresent) {
        // MIDI が出ない曲でも .mxl さえ在れば索引に残す（build.js / annotation.js が
        // mxl-only エントリを注釈なしで mxl 樹に載せてくれる仕様）。譜面は使えるので。
        mxlOnly++;
        entries.push({ ...entry, file: `${COLLECTION}/${job.outRel}.mxl` });
      }
      if (i % 200 === 0) console.log(`  progress: ${i}/${work.length}`);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, workers) }, (_, i) => worker(i)),
  );

  // composer.tsv に無い作曲者名は localize.js が info.composer を消してしまうので検証する。
  const tsvNames = new Set(
    Deno.readTextFileSync("composer.tsv").trimEnd().split("\n").flatMap((row) =>
      row.split("\t")
    ),
  );
  const missing = [
    ...new Set(
      entries.map((e) => e.composer).filter((c) => c && !tsvNames.has(c)),
    ),
  ].sort();

  entries.sort((a, b) => a.file.localeCompare(b.file));
  // --index-only: 索引だけを確定させる。失敗ログと修復版レジストリは各チャンクの
  // --force 実行で既に最終値になっているので触らない（このモードは変換・検証を
  // 一切しないので再計算もできない）。
  if (indexOnly) {
    await Deno.writeTextFile(
      join("vendor", `${COLLECTION}.json`),
      JSON.stringify(entries, null, "\t") + "\n",
    );
  } else if (noIndex) {
    // --no-index: チャンク実行中は索引と失敗ログを書かない（途中で落ちても既存の
    // 索引を壊さない）。修復版レジストリはチャンクごとに累積する仕様なので書く。
    console.log(
      `build_humdrum_polish[${COLLECTION}]: --no-index のため索引・失敗ログは書かない（このチャンクの分 ${entries.length} 件）`,
    );
  } else {
    await Deno.writeTextFile(
      join("vendor", `${COLLECTION}.json`),
      JSON.stringify(entries, null, "\t") + "\n",
    );
    // 前回の失敗ログを残さない（冪等性。失敗が無ければ消す）。
    if (failures.length) {
      await Deno.writeTextFile(FAILURE_LOG, failures.join("\n") + "\n");
    } else if (existsSync(FAILURE_LOG)) Deno.removeSync(FAILURE_LOG);
  }
  // 修復版レジストリも冪等に書き出す（修復が無ければ消す）。ファイル名順。
  const rescueLines = [...rescues.entries()].sort((a, b) =>
    a[0].localeCompare(b[0])
  )
    .flatMap(([file, r]) =>
      (["mid", "mxl"] as const).flatMap((k) =>
        r[k] ? [`${file}\t${k}\t${r[k]}`] : []
      )
    );
  if (rescueLines.length) {
    await Deno.writeTextFile(RESCUE_LOG, rescueLines.join("\n") + "\n");
  } else if (existsSync(RESCUE_LOG)) Deno.removeSync(RESCUE_LOG);

  console.log(
    indexOnly
      ? `build_humdrum_polish[${COLLECTION}]: 索引 ${entries.length} 件（うち mxl-only ${mxlOnly}）を再構成（--index-only: 変換・検証なし）` +
        ` / 修復履歴 ${rescueLines.length} 件（${RESCUE_LOG}）・失敗ログ（${FAILURE_LOG}）は維持`
      : `build_humdrum_polish[${COLLECTION}]: 索引 ${entries.length} 件（うち mxl-only ${mxlOnly}） / ` +
        `mid ok ${midOk} skip ${midSkip} fail ${midFail}（壊れトークン修復で救済 ${midFallback}, 時系列修復 ${midRebuilt}） / ` +
        `mxl ok ${mxlOk} skip ${mxlSkip}（壊れトークン修復 ${mxlSanitized}, 外交的版へ切替 ${mxlFallback}, 外交的版修復 ${mxlRawSanitized}, 失敗 ${mxlFail}）` +
        (failures.length
          ? ` / 失敗ログ ${failures.length} 件（${FAILURE_LOG}）`
          : "") +
        ` / 修復履歴 ${rescueLines.length} 件（${RESCUE_LOG}）`,
  );
  if (missing.length) {
    console.log(
      `warning: composer.tsv 未登録の作曲者 ${missing.length} 名（index では composer が消える）: ${
        missing.slice(0, 10).join(" / ")
      }${missing.length > 10 ? " …" : ""}`,
    );
  }
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
