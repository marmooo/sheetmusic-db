#!/usr/bin/env -S deno run -A
/** copy_openscore.ts — OpenScore (Lieder / StringQuartets) の .mid / .mxl を
 * vendor/ から docs/ へ「相対パスを保ったまま」コピーする。
 *
 *     vendor/<coll>/scores/<...>/lcXXXX.mid  → docs/mid/<coll>/scores/<...>/lcXXXX.mid
 *     vendor/<coll>/scores/<...>/lcXXXX.mxl  → docs/mxl/<coll>/scores/<...>/lcXXXX.mxl
 *
 * MXL 仕様では zip の先頭に `mimetype`（非圧縮）が必須だが、OpenScore 配布分は
 * MuseScore エクスポートのまま mimetype を持たないため、コピー時に先頭追加して
 * 再パックする（スコア本体の内容は無改変）。既に妥当なものはスキップするので冪等。
 *
 * .mid は generate_openscore_midi.ts が生成したもの（mscore で mscx/mscz から）を
 * 含む。StringQuartets は upstream に .mid が無いので生成が無いと docs/mid は空に
 * なる（build.js は空リストを出力する）。
 *
 * 使い方:  deno run -A tools/copy_openscore.ts
 */

import { existsSync, expandGlobSync } from "@std/fs";
import { dirname, join } from "@std/path";
import AdmZip from "adm-zip";
import { Buffer } from "node:buffer";

const COLLECTIONS = ["Lieder", "StringQuartets"];
const MIMETYPE = "application/vnd.recordare.musicxml";

/** 先頭が mimetype の正しい mxl か。 */
function mxlIsValid(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const names = new AdmZip(path).getEntries().map((e) => e.entryName);
    return names.length > 0 && names[0] === "mimetype";
  } catch {
    return false;
  }
}

/** src を mimetype 先頭付きで再パックして dst に書く（本体エントリは無改変）。 */
function buildMxl(src: string, dst: string): void {
  const tmp = dst + ".tmp";
  try {
    const zin = new AdmZip(src);
    // noSort: 書込時も挿入順を保つ（デフォルトは名前順ソート → mimetype 先頭要件に反する）
    const zout = new AdmZip(undefined, { noSort: true });
    const mt = zout.addFile("mimetype", Buffer.from(MIMETYPE, "utf-8"));
    mt.header.method = 0; // STORED（非圧縮）— MXL 仕様
    for (const entry of zin.getEntries()) {
      if (entry.entryName === "mimetype" || entry.isDirectory) continue;
      zout.addFile(entry.entryName, entry.getData(), entry.comment, entry.attr);
    }
    zout.writeZip(tmp);
    Deno.renameSync(tmp, dst);
  } finally {
    try {
      Deno.removeSync(tmp);
    } catch { /* tmp が無い */ }
  }
}

async function main(): Promise<number> {
  // import.meta.dirname は tools/ 自身（dirname は1回だけ）
  const root = dirname(Deno.realPathSync(import.meta.dirname!));
  let copiedMid = 0;
  let copiedMxl = 0;
  let skipped = 0;
  let missing = 0;

  for (const coll of COLLECTIONS) {
    const srcRoot = join(root, "vendor", coll);
    if (!existsSync(srcRoot)) {
      console.log(`skip ${coll}: ${srcRoot} not found`);
      missing++;
      continue;
    }
    for (const kind of ["mid", "mxl"] as const) {
      for (
        const { path: src } of expandGlobSync(join(srcRoot, "scores", "**", `*.${kind}`))
      ) {
        const rel = src.slice(srcRoot.length + 1);
        const dst = join(root, "docs", kind, coll, rel);
        if (kind === "mid") {
          if (existsSync(dst) && Deno.statSync(dst).size === Deno.statSync(src).size) {
            skipped++;
            continue;
          }
          Deno.mkdirSync(dirname(dst), { recursive: true });
          Deno.copyFileSync(src, dst);
          copiedMid++;
        } else {
          if (mxlIsValid(dst)) {
            skipped++;
            continue;
          }
          Deno.mkdirSync(dirname(dst), { recursive: true });
          buildMxl(src, dst);
          copiedMxl++;
        }
      }
    }
  }

  console.log(
    `copy_openscore: mid +${copiedMid}, mxl +${copiedMxl}, skipped ${skipped}, missing collections ${missing}`,
  );
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
