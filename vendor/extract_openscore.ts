// extract_openscore.ts
// OpenScore Lieder / StringQuartets 両対応のスコア一覧抽出スクリプト
//
// 使い方:
//   deno run --allow-read --allow-write extract_openscore.ts [repo_path] [output.json]
//
// 例:
//   deno run --allow-read --allow-write extract_openscore.ts ./Lieder
//   deno run --allow-read --allow-write extract_openscore.ts ./StringQuartets sq_scores.json
//
// デフォルト出力: openscore_scores.json

import { parse as parseYaml } from "jsr:@std/yaml";
import { walk } from "jsr:@std/fs/walk";
import { basename, join, relative } from "jsr:@std/path";

interface ComposerInfo {
  path: string;
  name: string;
  born?: string | number;
  died?: string | number;
  // 他のフィールドは無視
}

interface ScoreEntry {
  opus?: string;
  title: string;
  composer: string;
  born?: string;
  died?: string;
  date?: string;
  arranger?: string;
  source?: string;
  file: string;
  corpus?: "lieder" | "stringquartets";
}

/** ディレクトリ名から番号プレフィックスを除き、_ をスペースに */
function cleanName(raw: string): string {
  return raw
    .replace(/^\d+[a-zA-Z]?_/, "") // "01_" / "3a_" など
    .replace(/_/g, " ")
    .trim();
}

async function main() {
  const repoPath = Deno.args[0] ?? "./Lieder";
  const outputPath = Deno.args[1] ?? "openscore_scores.json";

  const scoresDir = join(repoPath, "scores");
  // data/ と Data/ の両方に対応（README 表記ゆれ対策）
  let composersPath = join(repoPath, "data", "composers.yaml");
  try {
    await Deno.stat(composersPath);
  } catch {
    composersPath = join(repoPath, "Data", "composers.yaml");
  }

  // composers.yaml を読み込み
  const composersYaml = await Deno.readTextFile(composersPath);
  const composersRaw = parseYaml(composersYaml) as Record<string, ComposerInfo>;

  // path (例: "Brahms,_Johannes") → ComposerInfo のマップ
  const composerByPath = new Map<string, ComposerInfo>();
  for (const info of Object.values(composersRaw)) {
    if (info?.path) {
      composerByPath.set(info.path, info);
    }
  }

  // scores/ のディレクトリ名と上流 composers.yaml の path が食い違う作曲者の
  // 対応表。vendor/Lieder は submodule 化により素の状態に戻したため、
  // パッチではなくここで吸収する。
  const composerPathAliases: Record<string, string> = {
    "Barnard,_Charlotte_Alington": "Barnard,_Charlotte_Alington_-_aka_Claribel",
    "Hensel,_Fanny": "Hensel,_Fanny_(Mendelssohn)",
  };
  const resolveComposer = (p: string): ComposerInfo | undefined =>
    composerByPath.get(composerPathAliases[p] ?? p);

  const results: ScoreEntry[] = [];

  // docs/ 側の file は "<collection>/<relPath>" 形式（build.js が
  // docs/mid/<collection>/... と docs/mxl/<collection>/... を結び付けに使う）。
  // collection は repoPath のディレクトリ名（./Lieder → Lieder）。
  const collection = repoPath.replace(/[\/\\]+$/, "").split(/[\/\\]/).pop()!;

  // lcXXXX.mid / lcXXXX.mxl (Lieder) と sqXXXX.* (String Quartets) を対象。
  // 同じ曲の .mid と .mxl は 1 エントリに集約し、file は .mid を優先する
  // （build.js は file.replace(/\.mid$/, ".mxl") で mxl ツリーを作るため）。
  interface Pair {
    mid?: string;
    mxl?: string;
  }
  const byStem = new Map<string, Pair>();
  for await (
    const entry of walk(scoresDir, {
      includeDirs: false,
      exts: [".mid", ".mxl"],
      match: [/(?:lc|sq)\d+\.(?:mid|mxl)$/i],
    })
  ) {
    const rel = relative(repoPath, entry.path).replace(/\\/g, "/");
    const stem = rel.replace(/\.(?:mid|mxl)$/i, "");
    const pair = byStem.get(stem) ?? {};
    if (/\.mid$/i.test(rel)) {
      pair.mid = rel;
    } else {
      pair.mxl = rel;
    }
    byStem.set(stem, pair);
  }

  for (const [stem, pair] of byStem) {
    // .mid が無い曲（StringQuartets 全件・Lieder の一部）は .mxl で代替
    const relPath = pair.mid ?? pair.mxl!;
    const parts = stem.split("/").slice(1); // "scores/..." → scores 配下の parts
    const fileName = basename(relPath);
    const isLieder = /^lc\d+\.(?:mid|mxl)$/i.test(fileName);
    const isSQ = /^sq\d+\.(?:mid|mxl)$/i.test(fileName);

    if (!isLieder && !isSQ) continue;

    // --- パス構造の解釈 ---
    // Lieder:   <composer>/<set>/<song>/lcXXXX.mscx   → parts.length >= 3
    // SQ:       <composer>/<set>/sqXXXX.mscx          → parts.length >= 2
    let composerPath: string;
    let setName: string;
    let titleSource: string; // タイトルの元になるディレクトリ名 or ファイル名

    if (isLieder) {
      if (parts.length < 3) {
        console.warn(`Unexpected Lieder path structure: ${relPath}`);
        continue;
      }
      composerPath = parts[0];
      setName = parts[1];
      titleSource = parts[2]; // song ディレクトリ
    } else {
      // String Quartets
      if (parts.length < 2) {
        console.warn(`Unexpected StringQuartets path structure: ${relPath}`);
        continue;
      }
      composerPath = parts[0];
      setName = parts[1];
      // SQ は set 名が作品名そのものになることが多い
      titleSource = setName;
    }

    const composerInfo = resolveComposer(composerPath);
    if (!composerInfo) {
      console.warn(`Composer not found for path: ${composerPath}`);
    }

    // title
    let title = cleanName(titleSource);

    // opus: set が "_"（Lieder の standalone）でなければ set 名を使う
    // SQ では set 名が実質タイトルなので、opus に入れると title と重複しやすい。
    // ここでは両方とも set 名を opus に入れる方針（Lieder 互換）。
    // SQ で title と opus が同じになる場合は opus を省略する。
    let opus: string | undefined;
    if (setName !== "_") {
      const cleanedSet = cleanName(setName);
      if (isLieder) {
        opus = cleanedSet;
      } else {
        // SQ: title と opus が同じなら opus は付けない（冗長回避）
        if (cleanedSet !== title) {
          opus = cleanedSet;
        }
        // 同じ場合は title のみ残す
      }
    }

    const entryObj: ScoreEntry = {
      title,
      composer: composerInfo?.name ??
        composerPath.replace(/_/g, " ").replace(/,/g, ""),
      file: `${collection}/${relPath}`,
      corpus: isLieder ? "lieder" : "stringquartets",
    };

    if (opus) {
      entryObj.opus = opus;
    }

    if (composerInfo?.born != null) {
      entryObj.born = String(composerInfo.born);
    }
    if (composerInfo?.died != null) {
      entryObj.died = String(composerInfo.died);
    }

    // date / arranger / source はディレクトリ構造や composers.yaml からは取れないため省略
    // （必要なら scores.yaml 等から追加可能）

    results.push(entryObj);
  }

  // ソート（composer → opus → title）
  results.sort((a, b) => {
    const c = a.composer.localeCompare(b.composer);
    if (c !== 0) return c;
    const o = (a.opus ?? "").localeCompare(b.opus ?? "");
    if (o !== 0) return o;
    return a.title.localeCompare(b.title);
  });

  await Deno.writeTextFile(
    outputPath,
    JSON.stringify(results, null, 2) + "\n",
  );

  const liederCount = results.filter((r) => r.corpus === "lieder").length;
  const sqCount = results.filter((r) => r.corpus === "stringquartets").length;
  console.log(
    `Extracted ${results.length} scores → ${outputPath}` +
      ` (lieder: ${liederCount}, stringquartets: ${sqCount})`,
  );
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    Deno.exit(1);
  });
}
