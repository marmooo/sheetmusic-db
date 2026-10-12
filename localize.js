import { dirname } from "@std/path";
import { expandGlobSync } from "@std/fs";

function loadComposers(langPos) {
  const db = new Map();
  const csv = Deno.readTextFileSync("composer.tsv");
  csv.trimEnd().split("\n").forEach((row) => {
    const composers = row.split("\t");
    composers.forEach((composer) => {
      db.set(composer, composers[langPos]);
      db.set(composer, composers[langPos]);
    });
  });
  return db;
}

function localizeAll() {
  for (const file of expandGlobSync("docs/*/json/**/*.json", { globstar: true })) {
    // list.json（build.js が生成する生データ）だけを en/ja に変換する。
    // en.json/ja.json 自体を再処理・削除しないようガードする（冪等性のため）。
    if (!file.path.endsWith("/list.json")) continue;
    const json = Deno.readTextFileSync(file.path);
    const db = JSON.parse(json);
    ["en", "ja"].forEach((lang, langPos) => {
      const composers = loadComposers(langPos);
      db.forEach((info) => {
        const composer = composers.get(info.composer);
        if (composer) {
          info.composer = composer;
        } else {
          delete info.composer;
        }
      });
      const result = JSON.stringify(db, null, "\t");
      const dir = dirname(file.path);
      Deno.writeTextFileSync(`${dir}/${lang}.json`, result);
    });
    Deno.removeSync(file.path);
  }
}

localizeAll();

