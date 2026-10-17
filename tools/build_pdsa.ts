#!/usr/bin/env -S deno run -A
/** build_pdsa.ts — Public Domain Song Anthology（UVA Dataverse）を取り込む。
 *
 *   コーパス名: Public Domain Song Anthology（David Berger & Chuck Israels、
 *               "With Modern and Traditional Harmonization"、Aperio Press）
 *   配布元:     https://dataverse.lib.virginia.edu/dataset.xhtml?persistentId=doi:10.18130/V3/C4RD06
 *               （DOI: 10.18130/V3/C4RD06、書籍本体は doi:10.32881/book2）
 *   ライセンス: CC0-1.0（Dataverse のメタデータに明記）
 *
 *   配布物は 3 系統（PDF 349 / Sibelius .sib 351 / MusicXML .xml 348）あるが、
 *   本ビルドが採用するのは MusicXML 348 曲のみ:
 *
 *     1. .xml → .mxl（mimetype を先頭に置いた zip へ再パック、**MusicXML 本体は
 *              バイト単位で無改変**＝権利表記の注入もしない）
 *              …… docs/mxl/PublicDomainSongAnthology/
 *     2. その .mxl から MuseScore で .mid …… docs/mid/PublicDomainSongAnthology/
 *        （音の出ない MIDI は残さず索引にも載せない。mscore が拒否した曲は
 *          上流 XML に手を加えた一時 mxl で再試行し、救済できたことを
 *          pdsa-rescued.log に記録する）
 *
 *   PDF は楽譜ビューアの素材にならない（このサイトは MIDI / MusicXML 専用）、
 *   .sib は Sibelius 専用形式なので採用しない。
 *
 * 索引のメタデータは MusicXML の `<work><work-title>` と
 * `<identification><creator>` から取る。上流の creator は
 * 「作曲者/作詞者」の複合表記（例 `Donaldson/Kahn`）が大多数なので、
 * CREDITS 表で作曲者・作詞者・編曲者に分離し、確認できる作曲者には生没年を
 * 付ける。`build.js` の生没年ゲート（filterCopyright：没年 1925 以降は除外、
 * JP は 1968）がそのまま効くので、Irving Berlin（1989 没）・Gershwin（1937 没）
 * などの曲は索引から外れる（ファイルは docs/ に残す＝lilypond-songs /
 * OpenScore Orchestra と同じ扱い）。
 *
 * 冪等（生成済みの .mxl / .mid はスキップ、--force で作り直し）。
 *
 * 使い方:
 *   deno run -A tools/build_pdsa.ts [--workers N] [--force]
 *       [--zip <path>] [--no-midi] [--limit N]
 *
 *   --zip <path> … 配布 zip の場所（既定 vendor/doi-10.18130-v3-c4rd06.zip、
 *                  環境変数 PDSA_ZIP でも指定可）
 *   --no-midi    … .mxl と索引だけ作り直す（mscore が無くても索引を作れる）
 */

import { existsSync } from "@std/fs";
import { basename, dirname, join } from "@std/path";
import AdmZip from "adm-zip";
import { Buffer } from "node:buffer";
import { countNoteOns, parseSmf } from "./smf.ts";

/** コレクション id = docs/{mid,mxl}/<id> と vendor/<id>.json に対応する。 */
const COLLECTION = "PublicDomainSongAnthology";
/** Dataverse の配布 zip（vendor/ に手で置く。README.md 参照）。 */
const DEFAULT_ZIP = join("vendor", "doi-10.18130-v3-c4rd06.zip");
/** zip 内の MusicXML が入ったディレクトリ（他の 2 系統は取り込まない）。 */
const XML_DIR = "PDSA XML Files/";
const DOI = "https://doi.org/10.18130/V3/C4RD06";
const MXL_MIME = "application/vnd.recordare.musicxml";
const CONVERT_TIMEOUT_MS = 300_000;
const PROBE_TIMEOUT_MS = 60_000;
const EXTRACT_CACHE = join("vendor", ".mxl-tmp", "mscore");
const MSCORE_NAMES = ["mscore", "mscore4portable", "musescore", "MuseScore4"];

type Runner = { cmd: string[]; env: Record<string, string> };

interface Credit {
  /** 作曲者（composer.tsv に無いと localize.js が表示から消す）。 */
  composer: string;
  /** 作詞者（上流の "/" の後ろ）。 */
  lyricist?: string;
  /** 編曲者（上流が creator type="arranger" で持つ曲と、伝統曲の整理者）。 */
  arranger?: string;
  /** 生没年（確認できるものだけ入れる＝サイト共通の方針）。 */
  born?: string;
  died?: string;
}

/** 無名・伝統曲を指す語（"/" の前後にこの語が来たら作曲者は Traditional）。 */
const GENRE = new RegExp(
  "^(Traditional|Anon\\.?|Anonymous|Nursery Rhyme|Morris Dance Tune|Cowboy Song|" +
    "New Orleans March|British WWI Song|American|English|Canadian|Appalachian|French|" +
    "Spanish|Russian|Scottish|Irish|British|Welsh|Cornish|Ukranian|Ukrainian|European|" +
    "Spring Carol)",
  "i",
);
const GENRE_WORD = /(Folk Song|Folk|Carol|Hymn|Ballad|Rhyme|Sea Chanty|Drinking Song|Dance Tune|Blues|Round|Game|Nursery|Spiritual)/;

function isGenre(s: string): boolean {
  return GENRE.test(s) || GENRE_WORD.test(s);
}

/** 上流の `<creator>` 文字列 → 作曲者 / 作詞者 / 編曲者 / 生没年。
 *  キーは空白を 1 個に畳んだ creator 文字列。載っていない表記は
 *  「"/" の前＝作曲者・後ろ＝作詞者」の既定規則（下の fallbackCredit）に任せる。
 *  生没年は確認できる作曲者だけ入れる（未載＝索引に残る＝サイトの方針）。 */
const CREDITS: Record<string, Credit> = {
  // --- 無名・伝統曲（"/" の後ろが作詞者） ---
  "Anon.": { composer: "Traditional" },
  "Anon./Oakeley": { composer: "Traditional", lyricist: "Oakeley" },
  "Anonymous/Smith": { composer: "Traditional", lyricist: "Smith" },
  "American Folk Song": { composer: "Traditional" },
  "English Folk Song": { composer: "Traditional" },
  "English Folk Song/Children's Game": { composer: "Traditional" },
  "English Nursery Rhyme": { composer: "Traditional" },
  "English Christmas Carol": { composer: "Traditional" },
  "English Ballad": { composer: "Traditional" },
  "English Drinking Song": { composer: "Traditional" },
  "Scottish Folk Song": { composer: "Traditional" },
  "Scottish Folk Song/Rbt. Burns": { composer: "Traditional", lyricist: "Robert Burns" },
  "Canadian Folk Song": { composer: "Traditional" },
  "Canadian/American Folk Song": { composer: "Traditional" },
  "American Nursery Rhyme": { composer: "Traditional" },
  "American/English Sea Chanty": { composer: "Traditional" },
  "Appalachian Folk Song": { composer: "Traditional" },
  "Spanish Folk Song": { composer: "Traditional" },
  "Russian Folk Song": { composer: "Traditional" },
  "Ukranian Christmas Carol": { composer: "Traditional" },
  "European Folk Song/Bangs": { composer: "Traditional", lyricist: "Bangs" },
  "French Folk Song/Taylor": { composer: "Traditional", lyricist: "Taylor" },
  "French Carol": { composer: "Traditional" },
  "Welsh Carol": { composer: "Traditional" },
  "Cornish Christmas Carol": { composer: "Traditional" },
  "Cowboy Song": { composer: "Traditional" },
  "Morris Dance Tune": { composer: "Traditional" },
  "New Orleans March": { composer: "Traditional" },
  "Nursery Rhyme": { composer: "Traditional" },
  "British WWI Song": { composer: "Traditional" },
  "Traditional Blues": { composer: "Traditional" },
  "Traditional 4-Part French Round": { composer: "Traditional" },
  "Traditional English nursery rhyme/game/Thos. P. Westendorf": {
    composer: "Traditional",
    lyricist: "Thos. P. Westendorf",
  },
  "Traditional/W.C. Handy": { composer: "Traditional", arranger: "W. C. Handy" },
  "Traditional Scotch Ballad/Burns": { composer: "Traditional", lyricist: "Burns" },
  "Scotch Air/Burns": { composer: "Traditional", lyricist: "Burns" },
  "British Hymn/John Newton": { composer: "Traditional", lyricist: "John Newton" },
  "English Hymn/Watts": { composer: "Traditional", lyricist: "Watts" },
  "Irish Ballad/Weatherly": { composer: "Traditional", lyricist: "Weatherly" },
  "Spring Carol/Neale": { composer: "Traditional", lyricist: "Neale" },
  "Austin/English Christmas Carol": { composer: "Traditional" },
  "Canning or Blake/English Nursery Rhyme": { composer: "Traditional", lyricist: "Canning or Blake" },
  "American Folk Song/Percy Montrose": { composer: "Percy Montrose" },
  // --- 古典・歌曲 ---
  "H. F. Lyte": { composer: "H. F. Lyte", born: "1793", died: "1847" },
  "Eliphalet Oram Lyte": { composer: "Eliphalet Oram Lyte", born: "1793", died: "1847" },
  "Franz Schubert": { composer: "Franz Schubert", born: "1797", died: "1828" },
  "Brahms": { composer: "Johannes Brahms", born: "1833", died: "1897" },
  "Antonin Dvorak": { composer: "Antonín Dvořák", born: "1841", died: "1904" },
  "Pyotr Tschaikowsky": { composer: "Pyotr Ilyich Tchaikovsky", born: "1840", died: "1893" },
  "Nikolai Rimsky-Korsakov": { composer: "Nikolai Rimsky-Korsakov", born: "1844", died: "1908" },
  "Mendelsohn/Wesley": { composer: "Felix Mendelssohn", born: "1809", died: "1847" },
  "Elgar/Benson": { composer: "Edward Elgar", born: "1857", died: "1934" },
  "MacDowell/Long": { composer: "Edward MacDowell", born: "1860", died: "1908" },
  "Gruber/Mohr & Young": { composer: "Franz Xaver Gruber", born: "1787", died: "1863", lyricist: "Joseph Mohr & Young" },
  "Ward/Bates": { composer: "Samuel Augustus Ward", born: "1847", died: "1903", lyricist: "Katharine Lee Bates" },
  "Smith/Key": { composer: "John Stafford Smith", born: "1750", died: "1836", lyricist: "Francis Scott Key" },
  "Wm. Steffe/Julia Ward Howe": { composer: "William Steffe", born: "1819", died: "1896", lyricist: "Julia Ward Howe" },
  "Lowell/Adams": { composer: "Lowell Mason", born: "1792", died: "1872", lyricist: "Adams" },
  "Redner/Brooks": { composer: "Lewis Redner", born: "1831", died: "1908" },
  "Kirkpatrick/Murray": { composer: "William J. Kirkpatrick", born: "1858", died: "1938" },
  "Jos. Brackett": { composer: "Joseph Brackett", born: "1797", died: "1882" },
  "Rbt. Lowry": { composer: "Robert Lowry", born: "1826", died: "1899" },
  "Franz Lehar English Lyrics by Adrian Ross": {
    composer: "Franz Lehár", born: "1870", died: "1948", lyricist: "Adrian Ross",
  },
  "Franz Lehar": { composer: "Franz Lehár", born: "1870", died: "1948" },
  "Macpherson/Paterson": {
    composer: "Christina Macpherson", born: "1864", died: "1951", lyricist: "A. B. 'Banjo' Paterson",
  },
  "Mason/Hale": { composer: "Lowell Mason", born: "1792", died: "1872", lyricist: "Sarah Josepha Hale" },
  "Denza/Turco": { composer: "Luigi Denza", born: "1846", died: "1922" },
  "Tucker/Cooper": { composer: "Henry Tucker", lyricist: "George Cooper" },
  "Sullivan/Baring-Gould": { composer: "Arthur Sullivan", born: "1842", died: "1900", lyricist: "Sabine Baring-Gould" },
  "Sullivan/Esrom": { composer: "Arthur Sullivan", born: "1842", died: "1900" },
  "Converse/Scriven": { composer: "Charles Crozat Converse", born: "1841", died: "1918" },
  "Spilman/Burns": { composer: "Jonathan E. Spilman", born: "1813", died: "1896" },
  "Poulton/Fosdick": { composer: "George R. Poulton", born: "1837", died: "1915" },
  "Butterfield/Johnson": { composer: "James Austin Butterfield", born: "1837", died: "1891" },
  "E. & G. de Curtis": { composer: "Ernesto De Curtis", lyricist: "Giovanni De Curtis" },
  "Sanderson/Scott": { composer: "James Sanderson" },
  "Danks/ Rexford": { composer: "Hart Pease Danks", lyricist: "Albert E. Rexford" },
  "Lawlor & Blake": { composer: "Charles B. Lawlor", lyricist: "James W. Blake" },
  "Frank. H Maynard": { composer: "Frank H. Maynard" },
  "Manuel Ponce": { composer: "Manuel Ponce", born: "1882", died: "1948" },
  "Sebastian Yradier": { composer: "Sebastián Iradier", born: "1809", died: "1865" },
  "Claude Joseph Rouget de Lisle": { composer: "Claude Joseph Rouget de L'isle", born: "1760", died: "1836" },
  "Ernst Anschütz": { composer: "Ernst Anschütz", born: "1780", died: "1861" },
  "Anders Fryxell": { composer: "Anders Fryxell", born: "1793", died: "1866" },
  "Queen Liliuokalani": { composer: "Liliʻuokalani", born: "1838", died: "1917" },
  "Zequinha de Abreu": { composer: "Zequinha de Abreu", born: "1880", died: "1914" },
  // --- 米国歌曲（生没年を確認できたものだけゲートにかける） ---
  "Dan Emmett": { composer: "Dan Emmett", born: "1815", died: "1904" },
  "Patrick Gilmore": { composer: "Patrick Gilmore", born: "1829", died: "1892" },
  "Stephen Foster": { composer: "Stephen Foster", born: "1826", died: "1864" },
  "Paul Dresser": { composer: "Paul Dresser", born: "1858", died: "1906" },
  "Caroline Norton": { composer: "Caroline Norton", born: "1808", died: "1877" },
  "Mary Dana Shindler": { composer: "Mary Dana Shindler", born: "1810", died: "1883" },
  "Edwin Pearce Christie": { composer: "Edwin Pearce Christy", born: "1815", died: "1874" },
  "Thos. P. Westendorf": { composer: "Thomas P. Westendorf", born: "1830", died: "1902" },
  "Harry Dacre": { composer: "Harry Dacre", born: "1857", died: "1922" },
  "Victor Herbert": { composer: "Victor Herbert", born: "1859", died: "1924" },
  "Victor Herbert/Rita Johnson Young": {
    composer: "Victor Herbert", born: "1859", died: "1924", lyricist: "Rita Johnson Young",
  },
  "Carrie Jacobs-Bond": { composer: "Carrie Jacobs-Bond", born: "1862", died: "1946" },
  "Jas. Pierpont": { composer: "James Lord Pierpont", born: "1822", died: "1896" },
  "James A Bland": { composer: "James A. Bland", born: "1854", died: "1916" },
  "James Bland": { composer: "James A. Bland", born: "1854", died: "1916" },
  "Jas. A. Bland": { composer: "James A. Bland", born: "1854", died: "1916" },
  "Septimus Winner": { composer: "Septimus Winner", born: "1827", died: "1902" },
  "Joseph Eastburn Winner": { composer: "Joseph Eastburn Winner", born: "1816", died: "1886" },
  "Tell Taylor": { composer: "Tell Taylor", born: "1862", died: "1926" },
  "Charles K. Harris": { composer: "Charles K. Harris", born: "1867", died: "1930" },
  "W. C. Handy": { composer: "W. C. Handy", born: "1873", died: "1958" },
  "Hughie Cannon": { composer: "Hughie Cannon", born: "1877", died: "1929" },
  "Wilbur Sweatman": { composer: "Wilbur Sweatman", born: "1882", died: "1961" },
  "Jelly Roll Morton": { composer: "Jelly Roll Morton", born: "1890", died: "1941" },
  "Spencer Williams": { composer: "Spencer Williams", born: "1889", died: "1959" },
  "Chauncey Olcott": { composer: "Chauncey Olcott", born: "1858", died: "1932" },
  "Fred Fisher": { composer: "Fred Fisher", born: "1875", died: "1942" },
  "Euday L. Bowman": { composer: "Euday L. Bowman", born: "1873", died: "1949" },
  "Lew Pollack": { composer: "Lew Pollack", born: "1890", died: "1946" },
  "Shelton Brooks": { composer: "Shelton Brooks", born: "1886", died: "1975" },
  "Thos. S. Allen": { composer: "Thomas S. Allen", born: "1876", died: "1947" },
  "Irving Berlin": { composer: "Irving Berlin", born: "1888", died: "1989" },
  "George M. Cohan": { composer: "George M. Cohan", born: "1878", died: "1942" },
  "Geo. M. Cohan": { composer: "George M. Cohan", born: "1878", died: "1942" },
  // --- 2 作者以上（"&" は 1 名義に畳まずそのまま残す） ---
  "McCarthy & Tierney": { composer: "Joseph McCarthy & Harry Tierney", born: "1885", died: "1965" },
  "Creamer/Layton": { composer: "Henry Creamer", born: "1879", died: "1930", lyricist: "James Johnson Layton" },
  "Layton/Creamer": { composer: "Henry Creamer", born: "1879", died: "1930", lyricist: "James Johnson Layton" },
  "Whiting/Egan": { composer: "Richard A. Whiting", born: "1876", died: "1927" },
  "Whiting/Egan & Kahn": { composer: "Richard A. Whiting", born: "1876", died: "1927", lyricist: "Raymond B. Egan & Gus Kahn" },
  "Donaldson/Kahn": { composer: "Walter Donaldson", born: "1893", died: "1947", lyricist: "Gus Kahn" },
  "Donaldson/Lewis & Young": { composer: "Walter Donaldson", born: "1893", died: "1947", lyricist: "Alfred Lewis & Roy Young" },
  "Gershwin/DeSylva": { composer: "George Gershwin", born: "1898", died: "1937", lyricist: "B. G. DeSylva" },
  "Gershwin/Caesar & Bryan": { composer: "George Gershwin", born: "1898", died: "1937", lyricist: "Howard Caesar & Bryan" },
  "Gershwin/Gershwin & DeSylva": { composer: "George Gershwin", born: "1898", died: "1937", lyricist: "Ira Gershwin & B. G. DeSylva" },
  "Kern/DeSylva": { composer: "Jerome Kern", born: "1885", died: "1945", lyricist: "B. G. DeSylva" },
  "Kern/Reynolds": { composer: "Jerome Kern", born: "1885", died: "1945" },
  "Blake/Sissle": { composer: "Eubie Blake", born: "1887", died: "1983", lyricist: "Noble Sissle" },
  "Mills/Sterling": { composer: "Kerry Mills", born: "1869", died: "1948" },
  "Van Alstyne/Kahn": { composer: "Egbert Van Alstyne", born: "1882", died: "1951", lyricist: "Gus Kahn" },
  "Van Alstyne/Williams": { composer: "Egbert Van Alstyne", born: "1882", died: "1951" },
  "Jackson & van Alstyne/Kahn": {
    composer: "Tony Jackson & Egbert Van Alstyne", born: "1882", died: "1951", lyricist: "Gus Kahn",
  },
  "Wenrich/Madden": { composer: "Percy Wenrich", born: "1880", died: "1952" },
  "Wenrich/Mahoney": { composer: "Percy Wenrich", born: "1880", died: "1952" },
  "Wenrich/Murphy": { composer: "Percy Wenrich", born: "1880", died: "1952" },
  "Henderson/Dixon & Rose": { composer: "Ray Henderson", born: "1896", died: "1970" },
  "Meyer/Leslie & Goetz": { composer: "George W. Meyer", born: "1884", died: "1954" },
  "Meyer/Ruby": { composer: "George W. Meyer", born: "1884", died: "1954" },
  "Carroll/McCarthy": { composer: "Harry Carroll", born: "1887", died: "1947" },
  "Monaco/McCarthy": { composer: "James P. Monaco", born: "1885", died: "1945" },
  "Williams/Warfield": { composer: "Clarence Williams", born: "1893", died: "1965" },
  "Williams/Judge": { composer: "Jack Judge", born: "1871", died: "1938", lyricist: "Harry Williams" },
  "Ayer/Brown": { composer: "Nat D. Ayer", born: "1887", died: "1952" },
  "Ayer/Grey": { composer: "Nat D. Ayer", born: "1887", died: "1952" },
  "Rose/Jolson & DeSylva": { composer: "Fred Rose", born: "1897", died: "1954" },
  "Capua & Mazzucchi/Capurro": {
    composer: "Eduardo di Capua & Alfredo Mazzucchi", born: "1848", died: "1917", lyricist: "Giovanni Capurro",
  },
  "Longo/Cottrau": { composer: "Teodoro Cottrau", born: "1827", died: "1882" },
  // --- フォールバック対象でも、アルファベット表記だけ揃えたいもの ---
  "Herbert/MacDonough": { composer: "Victor Herbert", born: "1859", died: "1924" },
  "Herbert/Rita Johnson Young": {
    composer: "Victor Herbert", born: "1859", died: "1924", lyricist: "Rita Johnson Young",
  },
};

/** 同一の creator 表記でも曲によって作曲者が異なるもの（旧名の綴りが混ざる
 *  フォン・ティルザー兄弟など）。キーは上流のファイル名（拡張子なし）。 */
const PER_FILE: Record<string, Credit> = {
  // Apple Blossom Time（1917）は Harry Von Tilzer 作。
  // ※ 上流のファイル名は記号を `_` に置換している（XML 本体の work-title は正しい）。
  "APPLE BLOSSOM TIME": {
    composer: "Harry Von Tilzer", born: "1871", died: "1946", lyricist: "Andy Fleeson",
  },
  // 以下は Albert Von Tilzer（1878-1956）作。
  "I USED TO LOVE YOU (But It_s All Over Now)": {
    composer: "Albert Von Tilzer", born: "1878", died: "1956", lyricist: "Will D. Brown",
  },
  "I WANT A GIRL Just Like The Girl That Married Dear Old Dad": {
    composer: "Albert Von Tilzer", born: "1878", died: "1956", lyricist: "Joe Dillon",
  },
  "PUT YOUR ARMS AROUND ME, HONEY": {
    composer: "Albert Von Tilzer", born: "1878", died: "1956", lyricist: "Ed McCarron",
  },
  "TAKE ME OUT TO THE BALLGAME": {
    composer: "Albert Von Tilzer", born: "1878", died: "1956", lyricist: "Jack Norworth",
  },
  // Wait 'Till the Sun Shines, Nellie（1918）は Harry Von Tilzer 作。
  "WAIT _TILL THE SUN SHINES, NELLIE": {
    composer: "Harry Von Tilzer", born: "1871", died: "1946", lyricist: "Andrew B. Sterling",
  },
};

function fallbackCredit(raw: string): Credit {
  const [first, ...rest] = raw.split("/");
  const lyricist = rest.filter((s) => !isGenre(s)).join(" / ").trim();
  if (isGenre(first)) return { composer: "Traditional", lyricist: lyricist || undefined };
  return { composer: first.trim(), lyricist: lyricist || undefined };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** 空白類（改行・タブ・NBSP）を 1 個の半角スペースに畳む。 */
function tidy(s: string): string {
  return s.replace(/[\s ]+/g, " ").trim();
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? tidy(decodeEntities(m[1])) : "";
}

interface Meta {
  title: string;
  composer: string;
  lyricist: string;
  arranger: string;
  born: string;
  died: string;
}

function metadata(xml: string, stem: string): Meta {
  const title = tag(xml, "work-title") || stem;
  // 上流の creator（type の無いもの＝composer 扱い）と type="arranger"。
  const creators: { type: string; value: string }[] = [];
  for (const m of xml.matchAll(/<creator\b([^>]*)>([\s\S]*?)<\/creator>/g)) {
    const type = m[1].match(/type="([^"]*)"/)?.[1] ?? "composer";
    creators.push({ type, value: tidy(decodeEntities(m[2])) });
  }
  const raw = creators.find((c) => c.type === "composer")?.value ?? "";
  const arrangerRaw = creators.find((c) => c.type === "arranger")?.value;
  const override = PER_FILE[stem];
  const credit = override ?? CREDITS[raw] ?? fallbackCredit(raw);
  // 上流が type="arranger" で持つ曲は併記（既定では CREDITS 側の arranger）。
  let arranger = credit.arranger ?? "";
  if (arrangerRaw && arrangerRaw !== credit.composer) arranger = arrangerRaw;
  return {
    title,
    composer: credit.composer,
    lyricist: credit.lyricist ?? "",
    arranger,
    born: credit.born ?? "",
    died: credit.died ?? "",
  };
}

/** MXL 仕様では先頭に非圧縮の mimetype が必須。MusicXML 本体は無改変で入れる。 */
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

/** `--version` が exit 0 になるか（AppImage は一度失敗することがあるので 3 回まで再試行）。 */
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

/** MuseScore が拒否する `<time-modification>`（actual 2 : normal 1 は実在しない
 *  タプレット）を外した MusicXML を返す。配布する .mxl は無改変のまま、
 *  MIDI 生成だけに使う（音価は <duration> で与えられているので再生時間は変わらない）。
 *  対象は CAROL OF THE BELLS の 1 曲（exit=40 ＝ミュートの import 失敗）。 */
function stripDegenerateTuplets(xml: string): { xml: string; removed: number } {
  let removed = 0;
  const out = xml.replace(
    /\s*<time-modification>([\s\S]*?)<\/time-modification>/g,
    (block, body: string) => {
      const actual = body.match(/<actual-notes>(\d+)<\/actual-notes>/)?.[1];
      const normal = body.match(/<normal-notes>(\d+)<\/normal-notes>/)?.[1];
      // 実在しない組（2:1 など）だけ外す。本物のタプレット（3:2 / 5:4 など）は残す。
      if (actual && normal && (+actual === +normal || +normal < 1 || (+actual === 2 && +normal === 1))) {
        removed++;
        return "";
      }
      return block;
    },
  );
  return { xml: out, removed };
}

/** mscore が拒否した曲を、上流 MusicXML に手を加えた一時 mxl で再試行する。
 *  成功したら救済レジストリ（TSV）に記録する。配布物（docs/mxl）は無改変。 */
async function rescueMidi(j: Job, runner: Runner, firstError: string): Promise<string | null> {
  const rawXml = new TextDecoder().decode(new AdmZip(j.zip).readFile(`${XML_DIR}${j.stem}.xml`));
  const { xml: fixed, removed } = stripDegenerateTuplets(rawXml);
  if (removed === 0) return firstError;
  const rescueDir = join("vendor", ".pdsa-tmp", "rescue");
  Deno.mkdirSync(rescueDir, { recursive: true });
  const tmpMxl = join(rescueDir, `${j.stem}.rescued.mxl`);
  try {
    packMxl(fixed, j.stem, tmpMxl);
    const err = await toMidi(tmpMxl, j.mid, runner);
    if (err === null) {
      appendRescueLog(
        `${j.stem}.mid\t${j.stem}.mxl\ttime-modification ${removed} 件除去\t${firstError}`,
      );
      return null;
    }
    return `${firstError} / 救済後も失敗: ${err}`;
  } finally {
    try {
      Deno.removeSync(tmpMxl);
    } catch { /* 生成されていない */ }
  }
}

/** 救済レジストリ（TSV・累積）。冪等（同じ曲の行は付け替えない）。 */
function appendRescueLog(line: string): void {
  const path = "pdsa-rescued.log";
  let prev = "";
  try {
    prev = Deno.readTextFileSync(path);
  } catch { /* 初回 */ }
  if (prev.split("\n").some((l) => l.startsWith(line.split("\t")[0] + "\t"))) return;
  Deno.writeTextFileSync(path, prev + line + "\n");
  console.log(`rescued: ${line.replace(/\t/g, " / ")}`);
}

interface Job {
  stem: string;
  /** 配布 zip のパス（救済時に同じ zip から MusicXML を読み直す）。 */
  zip: string;
  mxl: string;
  mid: string;
  meta: Meta;
}

async function main(): Promise<number> {
  let workers = 3;
  let force = false;
  let noMidi = false;
  let limit = 0;
  let zipPath = Deno.env.get("PDSA_ZIP") ?? DEFAULT_ZIP;
  const args = Deno.args;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") force = true;
    else if (args[i] === "--no-midi") noMidi = true;
    else if (args[i] === "--workers") workers = parseInt(args[++i] ?? "3", 10) || 3;
    else if (args[i] === "--limit") limit = parseInt(args[++i] ?? "0", 10) || 0;
    else if (args[i] === "--zip") zipPath = args[++i] ?? zipPath;
  }
  if (!existsSync(zipPath)) {
    console.log(
      `build_pdsa: ${zipPath} が無い（https://doi.org/10.18130/V3/C4RD06 から取得して vendor/ に置く。\n` +
        `           --zip <path> / PDSA_ZIP=<path> でも指定できる。README.md 参照）`,
    );
    return 0;
  }

  // 1. zip 内の MusicXML を .mxl にして docs/mxl へ（メタデータもここで拾う）。
  const zip = new AdmZip(zipPath);
  const xmlEntries = zip.getEntries()
    .filter((e) => !e.isDirectory && e.entryName.startsWith(XML_DIR) && e.entryName.endsWith(".xml"))
    .sort((a, b) => a.entryName.localeCompare(b.entryName));
  if (xmlEntries.length === 0) {
    console.log(`build_pdsa: ${zipPath} に ${XML_DIR}*.xml が無い`);
    return 0;
  }

  const jobs: Job[] = [];
  let mxlOk = 0;
  let mxlSkip = 0;
  for (const entry of xmlEntries) {
    const stem = basename(entry.entryName, ".xml");
    if (limit && jobs.length >= limit) break;
    const rawXml = new TextDecoder().decode(entry.getData());
    const meta = metadata(rawXml, stem);
    const mxl = join("docs", "mxl", COLLECTION, `${stem}.mxl`);
    const mid = join("docs", "mid", COLLECTION, `${stem}.mid`);
    if (force || !existsSync(mxl) || Deno.statSync(mxl).size === 0) {
      Deno.mkdirSync(dirname(mxl), { recursive: true });
      // MusicXML 本体は無改変（上流の XML とバイト単位で同じ）。権利表記の注入もしない。
      packMxl(rawXml, stem, mxl);
      mxlOk++;
    } else {
      mxlSkip++;
    }
    jobs.push({ stem, zip: zipPath, mxl, mid, meta });
  }

  // 2. docs/mxl の実物 .mxl → .mid（配布物の正当性もここで確かまる）。
  const failed = new Set<string>();
  let convOk = 0;
  let convSkip = 0;
  if (noMidi) {
    console.log("build_pdsa: --no-midi のため .mid を作りません");
  } else {
    const runner = await findMscore(dirname(Deno.realPathSync(import.meta.dirname!)));
    if (runner === null) {
      console.log(
        "WARNING: MuseScore (mscore) が無いので .mid を生成しません（.mxl は生成済み）。\n" +
          "         MuseScore を入れるか、MuseScore-*.AppImage を tools/ に置くか、\n" +
          "         MSCORE=/path/to/mscore を設定してください（README.md 参照）。",
      );
    } else {
      let next = 0;
      const worker = async () => {
        while (true) {
          const i = next++;
          if (i >= jobs.length) return;
          const j = jobs[i];
          if (!force && existsSync(j.mid) && Deno.statSync(j.mid).size > 0) {
            convSkip++;
            continue;
          }
          Deno.mkdirSync(dirname(j.mid), { recursive: true });
          const first = await toMidi(j.mxl, j.mid, runner!);
          // mscore が拒否した曲は上流 XML に手を加えた一時 mxl で再試行（docs/mxl は無改変）。
          const err = first === null ? null : await rescueMidi(j, runner!, first);
          if (err === null) convOk++;
          else {
            failed.add(j.stem);
            console.log(`warning: ${j.mid}: ${err}`);
            try {
              Deno.removeSync(j.mid);
            } catch { /* 生成されていない */ }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, workers) }, () => worker()));
    }
  }

  // 3. 索引 json（音が出ない MIDI のエントリは残さない）。
  const listed = jobs
    .filter((j) => !failed.has(j.stem))
    .map((j) => {
      const e: Record<string, string> = {
        title: j.meta.title,
        composer: j.meta.composer,
      };
      if (j.meta.lyricist) e.lyricist = j.meta.lyricist;
      if (j.meta.arranger) e.arranger = j.meta.arranger;
      if (j.meta.born) e.born = j.meta.born;
      if (j.meta.died) e.died = j.meta.died;
      e.source = DOI;
      e.file = `${COLLECTION}/${j.stem}.mid`;
      return e;
    });

  // composer.tsv に無い作曲者名は localize.js が info.composer を消してしまうので検証する。
  const tsv = new Set(
    Deno.readTextFileSync("composer.tsv").trimEnd().split("\n").map((row) => row.split("\t")[0]),
  );
  const unknown = [...new Set(listed.map((e) => e.composer))].filter((c) => !tsv.has(c));
  if (unknown.length) {
    console.log(`warning: composer.tsv に無い作曲者名（ja.json で composer が消えます）:\n  ${unknown.join("\n  ")}`);
  }
  const json = JSON.stringify(listed, null, "\t") + "\n";
  await Deno.writeTextFile(join("vendor", `${COLLECTION}.json`), json);

  const dated = listed.filter((e) => e.died).length;
  console.log(
    `build_pdsa: mxl +${mxlOk} (skip ${mxlSkip}) / mid +${convOk} (skip ${convSkip}, 失敗 ${failed.size}) / ` +
      `索引 ${listed.length} 件（うち生没年付き ${dated} 件＝${COLLECTION} 全 ${jobs.length} 曲中）`,
  );
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
