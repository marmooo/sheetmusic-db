import { existsSync } from "@std/fs";

function getThresholdYear(country) {
  if (country && country.startsWith("JP")) {
    return 1968;
  } else {
    return 1925;
  }
}

function filterCopyright(data) {
  return data.filter((info) => {
    const thresholdYear = getThresholdYear(info.country);
    const thresholdCentury = Math.floor(thresholdYear / 100);
    const born = parseInt(info.born);
    if (data.maintainer) {
      if (data.composer == data.maintainer) return true;
      if (data.arranger == data.maintainer) return true;
    }
    if (born < 100) {
      if (born > thresholdCentury) return false;
    } else {
      if (born > thresholdYear) return false;
    }
    const died = parseInt(info.died);
    if (died < 100) {
      if (died <= thresholdCentury) return true;
    } else {
      if (died <= thresholdYear) return true;
    }
    if (!born && !died) return true;
    return false;
  });
}

function minify(db) {
  db.forEach((info) => {
    for (const [k, v] of Object.entries(info)) {
      if (!v || v == "") {
        delete info[k];
      }
    }
  });
  return db;
}

function getDirName(filePath) {
  const dir = filePath.split("/")[1];
  if (filePath.endsWith("list.json")) {
    return dir;
  } else {
    return dir.slice(0, -5);  // remove ".json"
  }
}

function complementTable(info, data) {
  const country = info.country;
  const composer = info.composer;
  const maintainer = info.maintainer;
  const web = info.web;
  const license = info.license;
  data.forEach((datum) => {
    if (!datum.country && country) datum.country = country;
    if (!datum.composer && composer) datum.composer = composer;
    if (!datum.maintainer && maintainer) datum.maintainer = maintainer;
    if (!datum.web) datum.web = web;
    if (!datum.license) datum.license = license;
  });
}

function getCollections() {
  const json = Deno.readTextFileSync("docs/collections.json");
  const data = JSON.parse(json);
  const collections = new Map();
  data.forEach((datum) => {
    collections.set(datum.id, datum);
  });
  return { collections, data };
}

const { collections, data: collectionList } = getCollections();
const jsonFiles = [
  // mutopia は旧 crawl の vendor/mutopia/list.json を廃し、.ly から直接作った
  // vendor/mutopia.json を読む（生成: tools/extract_mutopia.ts）。
  "vendor/mutopia.json",
  // OpenScore Orchestra（上流: markGotham/hauptstimme）は
  // tools/build_openscore_orchestra.ts が注釈を抜いた .mxl と .mid を作りながら
  // この索引も書き換える（音の出ない .mid は載せない）。
  "vendor/OpenScoreOrchestra.json",
  // humdrum-polish-scores（ポーランド図書館の Humdrum スコア）は
  // tools/build_humdrum_polish.ts が sic 訂正版の .mid/.mxl とこの索引を書く
  //（音の出ない .mid は載せない。生没年は各ファイルの !!!CDT から）。
  "vendor/humdrum-polish-scores.json",
  // humdrum-chopin-first-editions（ショパン初版 512 曲）も同じツールの
  // --collection 指定で生成する（源に CDT が無いので 1810-1849 を代入）。
  "vendor/humdrum-chopin-first-editions.json",
  // PublicDomainSongAnthology（UVA Dataverse のパブリックドメイン歌曲集、CC0）は
  // tools/build_pdsa.ts が zip 内の MusicXML を .mxl に再パックし、その .mxl から
  // MuseScore で作った .mid とこの索引を書く（生没年が無い作曲者は上流の
  // CC0 宣言に従い索引に残る）。
  "vendor/PublicDomainSongAnthology.json",
  // gregobasecorpus（GregoBase の gabc 楽譜 9,130 曲、CC0）は
  // tools/build_gregobase.ts が自前の gabc パーサ（tools/gabc.ts）で
  // MusicXML と SMF を直接書き出し、この索引を書く
  //（音の出ない .mid は載せない）。
  "vendor/gregobasecorpus.json",
  "vendor/lilypond-songs.json",
  "vendor/music-abc.json",
  "vendor/tunebook-abc.json",
  "vendor/ABC_TuneBooks.json",
  "vendor/Lieder.json",
  "vendor/StringQuartets.json",
];
jsonFiles.forEach((jsonFile) => {
  console.log(jsonFile);
  const dir = getDirName(jsonFile);
  const json = Deno.readTextFileSync(jsonFile);
  const originalData = JSON.parse(json);
  const data = structuredClone(originalData);
  complementTable(collections.get(dir), data);
  const usefulData = filterCopyright(data);
  const fileSet = new Set(usefulData.map((datum) => datum.file));
  const filtered = originalData.filter((datum) => fileSet.has(datum.file));
  minify(filtered);
  // MID tree: entries pointing at an existing .mid. (OpenScore collections also
  // carry .mxl-only entries — StringQuartets has no MIDI upstream — those
  // belong to the MXL tree alone.)
  const midFiltered = filtered.filter((info) =>
    info.file.endsWith(".mid") && existsSync(`docs/mid/${info.file}`)
  );
  const midResult = JSON.stringify(midFiltered, null, "\t");
  Deno.mkdirSync(`docs/mid/json/${dir}`, { recursive: true });
  Deno.writeTextFileSync(`docs/mid/json/${dir}/list.json`, midResult);
  // MXL tree: same entries, file -> .mxl (direct .mxl entries pass through),
  // only where the .mxl exists
  const mxlFiltered = filtered
    .map((info) => ({ ...info, file: info.file.replace(/\.mid$/, ".mxl") }))
    .filter((info) => existsSync(`docs/mxl/${info.file}`));
  const mxlResult = JSON.stringify(mxlFiltered, null, "\t");
  Deno.mkdirSync(`docs/mxl/json/${dir}`, { recursive: true });
  Deno.writeTextFileSync(`docs/mxl/json/${dir}/list.json`, mxlResult);
});

// 6. コレクション索引のツリー別コピー。docs/mid は全件、docs/mxl は実物の
//    .mxl があるコレクションだけ（MIDI 専用の mutopia / lilypond-songs は除く）。
//    docs/collections.json を直したら再 build すること。
Deno.writeTextFileSync(
  "docs/mid/collections.json",
  JSON.stringify(collectionList, null, "\t") + "\n",
);
Deno.writeTextFileSync(
  "docs/mxl/collections.json",
  JSON.stringify(collectionList.filter((d) => existsSync(`docs/mxl/${d.id}`)), null, "\t") + "\n",
);
