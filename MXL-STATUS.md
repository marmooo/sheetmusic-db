# MXL 生成パイプライン — 作業状況メモ

（2026-10-09 時点の作業まとめ。**2026-10-10 の最終決定は下記「最終決定」節を参照。**）

## 最終決定（2026-10-10）: LilyPond 系 mxl は不採用（mid のみ採用）

**採用 / 不採用:**

- **採用**: mxl = ABC 系 3 コレクション（`ABC_TuneBooks` / `music-abc` / `tunebook-abc`、croma 生成）
  ＋ **OpenScore 系 2 コレクション（`Lieder` / `StringQuartets`、MuseScore 出力の mxl を直接採用。
  もとは .mscx 同梱ではなく mxl/mid 同梱で、ly-to-musicxml を経由しないため高忠実度 → 下記「OpenScore 追加」節）**。
  mid は全 8 コレクションで採用（LilyPond 系も **midi だけは採用**）。
- **不採用**: `mutopia` / `lilypond-songs` の mxl（**ly-to-musicxml 生成のもののみ**）。
  実施済みの変更:
  - `docs/mxl/mutopia/`（1313 件）・`docs/mxl/lilypond-songs/`（218 件）を削除
  - `docs/mxl/json/{mutopia,lilypond-songs}/{en,ja}.json` を空配列 `[]` に
    （= 次回フルビルド時に localize.js が生成する値と同一。参照側は「mxl 0件」として安全）
  - `build.sh` step1 を `--collections music-abc,tunebook-abc,ABC_TuneBooks` に制限

**理由（出力品質の実測。楽譜アプリとしての精度基準を満たさない）:**

- **ビーム全欠落**: LilyPond 系は全作品 `<beam>` 0 本
  （例: mutopia 474 は eighth/16th が 307 個あるのに 0 本、`BeamEvent unsupported` 警告 102 件）。
- **小節過多（リズム誤差）・声部スキップ**: サンプル 8 作品中 5〜6 作品で発生。
- **lilypond-songs でも同程度**（ビーム 0/8 本、小節過多・声部スキップ 6/8）→
  mutopia 固有の問題ではなく **ly-to-musicxml パイプライン全体の問題**。
  成功率 96% の lilypond-songs も同じ品質基準未達のため、両方とも不採用とした。
- **ABC（croma）はリズム・声部とも正確**（ビーム 0 本は共通だが警告はメタデータのみ）→ 採用。
- MIDI は Mutopia 等からコピー（忠実・変換なし）なので全コレクション再生可能。

**コードは無改変で残存**（`tools/build_mxl.py`・`tools/mxl_sources.py`・`tools/lilypond-compat.sh` 等。
`build.sh` の `--collections` 引数を戻すだけで再生成可能 = 将来の再採用を想定）。

**再検証トリガー（sightread の Writer 公開を待つ）:**

- 2026-10-10 調査: sightread の LilyPond→MusicXML コンバータは
  - `@sightread/lilypond-wasm`（LilyPond 2.26 の WASM、npm 公開）と
    `@sightread/lilypond-eventdocument`（内部イベント→型付き文書ダンプ、npm 公開）は**公開済み**。
  - しかし **score → MusicXML の Writer は非公開**（sightread.dev の minify バンドル内にのみ存在、
    ブラウザ Worker 依存）。実ブラウザ上では `<beam>` 出力コードを確認済み（= ビーム欠落は解消見込み）
    だが、小節過多・声部スキップの品質は検証不能。
  - なお同ツールは古い `\version` の譜面を convert-ly へ誘導する version gate があり、
    Mutopia の最大失敗要因（旧版 LilyPond 非互換）自体も解決しない。
- Writer（または代替の高忠実度変換器）が公開されたら、上記手順で再検証・再採用を検討。

## OpenScore 追加（2026-10-10）: Lieder / StringQuartets

vendor 追加: `vendor/Lieder`（OpenScore Lieder, CC0）、`vendor/StringQuartets`（同, CC0）、
`vendor/{Lieder,StringQuartets}.json`、`vendor/extract_openscore.ts`。

**品質**: MuseScore 出力の mxl をそのまま採用（ly-to-musicxml 非経由）。全件 `score-partwise`、
**ビーム有り**（数百〜1.2万本/曲＝前日の「ビーム全欠落」問題に該当しない）。LilyPond 系の
リズム誤差・声部スキップも無し。

**変更点:**

- `vendor/extract_openscore.ts`: 拡張子を `.mscx` → `.mid` / `.mxl` に変更
  （同一曲は1エントリに集約し `file` は .mid 優先、`file` に collection 名のプレフィックス付与）。
  → json 再生成: Lieder 1462 件（mid 1352 + mxl のみ 110）/ StringQuartets 196 件（全件 mxl のみ）。
- `tools/copy_openscore.ts`（新規、TypeScript）: vendor → `docs/mid/<coll>/...`・`docs/mxl/<coll>/...` へ
  **相対パス維持でコピー**。mxl は upstream が mimetype エントリを持たないためコピー時に
  先頭追加・再パック（全1658件、本体無改変。adm-zip `noSort` で mimetype 先頭を保証）。冪等。
- `build.js`: jsonFiles に2件登録。mid ツリーは「既存 .mid のみ」、mxl ツリーは
  .mxl 直接エントリも許容（`file.replace(/\.mid$/,'.mxl')` は .mxl を無変換で通過）。
- `annotation.js`: MIDI が無い mxl（SQ 全件・Lieder の mxl-only）は注釈なしで保持
  （従来は null→削除）。difficulty 0 の MIDI 付きは従来通り除外。
- `localize.js`: `list.json` のみ処理するガード追加（en/ja を再処理・削除しない冪等化）。
- `docs/collections.json`: `Lieder` / `StringQuartets` を追加（CC0-1.0）。
- `composer.tsv`: 新規作曲者139名を追記（ja は暫定で原語 romaji、後で翻訳差し替え可）。
  副作用: 未登録だった mutopia 3 件の composer が en/ja に復活（それ以外の既存 json は無変更）。
- `build.sh`: step1 に `deno run -A tools/copy_openscore.ts` を追加。

**結果（著作権フィルタ filterCopyright 適用後）:**

MIDI 生成導入**前**の暫定:

| collection | コピー mid/mxl | mid json | mxl json |
|---|--:|--:|--:|
| Lieder | 1352 / 1462 | 1066 | 1130（うち64は注釈なし） |
| StringQuartets | 0 / 196 | 0 | 167（全件注釈なし） |

**StringQuartets の MIDI 欠損 → 解決（2026-10-10）**: upstream に .mid が無いため
当初は mxl のみだったが、`tools/generate_openscore_midi.ts`（新規、TypeScript）で
**mscore（MuseScore）により .mscx/.mscz → .mid を生成**するようにした
（Lieder のみ mxl の110件も同様）。build.sh step1a として実行、冪等。
mscore はリポジトリに置けないため README に導入手順を記載（`MSCORE` env /
PATH / `tools/*.AppImage` の3通り。無ければ警告して継続・mxl は影響なし）。
AppImage の直接実行・mscz 変換・offscreen 実行はいずれも動作確認済み。
※ 新規ツールは方針として TypeScript（Deno）で記述（`build_mxl.py` 等 python-ly
依存の既存 Python ツールのみ据え置き）。当初 Python 版として書いた2本は
TS 版で置き換え済み（`deno check` 通過・実変換で検証）。
※ 生成後に `vendor/extract_openscore.ts` を再実行して json を .mid 優先に
更新する必要がある（build.sh step1c に組み込み済み）。

**MIDI 生成後（2026-10-10・最終）**: 全306曲を変換成功（Lieder の mxl-only 110 ＋
StringQuartets 196）、著作権フィルタ後:

| collection | コピー mid/mxl | mid json | mxl json |
|---|--:|--:|--:|
| Lieder | 1462 / 1462 | 1130（全件注釈付き） | 1130 |
| StringQuartets | 196 / 196 | 167（全件注釈付き） | 167 |

mid ツリーと mxl ツリーが完全に一致し、StringQuartets も再生・注釈が可能になった。

## 最終結果（全件実行済み）

`sh build.sh`（または `python3 tools/build_mxl.py`）で全件生成完了。

| collection | mid エントリ | mxl 生成 | 成功率 |
|---|--:|--:|--:|
| ABC_TuneBooks | 1922 | 1922 | 100% |
| music-abc | 187 | 187 | 100% |
| tunebook-abc | 64 | 64 | 100% |
| lilypond-songs | 210 | 202 | 96% |
| **mutopia** | 3566 | **1162** | **33%** |
| **合計** | **5949** | **3537** | 59% |

- 成功分はすべて正しい .mxl（mimetype 先頭・container.xml・score.partwise、実ノート入り）。
- 失敗は `mxl-failures.log` に詳細あり。主因は **mutopia の古い譜面**（LilyPond 2.1–2.5 / 2000–2009年）で、convert-ly でも救えない深い非互換：
  - 空スコア（bare `\context` クリエイタ等）213件、Scheme 互換（`#:optional` 等）186件、構文140件、その他。
- ABC の失敗は croma が嚴格（`K:` 欠落・本体なし = メタデータのみのツーン）で abcjs が寛容だったもの。正当な除外。
- lilypond-songs の失敗8件も「空スコア」＋ util.ly 1件。

### mutopia 改善の選択肢（未実施）
- bare `\context <Type> \var` → `\new` は試したが recovering 0 件だったため差し戻し済み。
- 空スコアの根本原因は譜面ごとに多様。 ancient 譜面への個別対応は範囲外。

## 目標

- `docs/<collection>/*.mid` → `docs/mid/<collection>/*.mid` に移動。
- `docs/mxl/<collection>/NNNN.mxl`（圧縮 MusicXML）を新規生成。
  - 番号は `docs/mid/<collection>/NNNN.mid` と 1:1 で対応。
  - LilyPond 源は `ly-to-musicxml`、ABC 源は `croma` で変換。
- `docs/json` を `docs/mid/json` と `docs/mxl/json` の 2 本立てに分割。
- 範囲は sheetmusic-db ディレクトリ内のみ（システム導入・.venv 改変はしない。既存の一時パッチは復元済み）。

## 対象件数（エントリ数）

| collection | エントリ数 | 源 |
|---|---|---|
| mutopia | 3713 | RDF id → lyFile / midFile |
| ABC_TuneBooks | 1950 | ABC チャンク（位置マッピング） |
| music-abc | 194 | 同上 |
| tunebook-abc | 64 | 同上 |
| lilypond-songs | 226 | `vendor/lilypond-songs.json.org` の `ly` 順 |
| **計** | **6147** | mid は 6148 本（lilypond-songs に 0227.mid が json に無し） |

## 検証済みツール

- `.venv/bin/ly-to-musicxml` … `--lilypond-bin <wrapper>` 経由で動作確認済み。
- `vendor/croma/target/release/croma xml -o out.musicxml file.abc` … exit 0（`S:`/`B:` 未知フィールドは警告のみ）。
- `/usr/bin/convert-ly` … **要互換ラッパー**（下記）。
- `/usr/bin/zip` … `zip -X -0`（mimetype 先頭）→ `zip -X -9` で正しい mxl が作れる（adm-zip は使わない）。

## 重要な制約・発見

1. **python-ly 解決は score の祖先ディレクトリを辿る**
   - 一時 workdir は `vendor/` 配下に置くこと（例 `vendor/.mxl-tmp/`）。
   - `/tmp` 置きは `Unable to locate python-ly XML export script relative to ...` で失敗（実測）。
2. **convert-ly はシステム Python で動かす**
   - 実行: `/usr/bin/python3 tools/convert-ly-compat.py /usr/bin/convert-ly -e <file>`
   - mise の Python 3.10 では `re._parser` が無くクラッシュ。3.12 では OK。
   - ラッパーは `re._parser.parse_template` フックで旧テンプレート構文を救済。
   - 検証: v20(2.0.0) → exit 0 で `\version "2.24.0"` に変換成功。
     v21(2.1.0) → exit 1・rule error 1 件（自動連桁設定）だが 2.5.18 まで部分変換、トレースバック無し。
   - **exit != 0 でも続行可否は lilypond の結果で判定する**方針。
3. **lilypond ラッパー**（`tools/lilypond-compat.sh` モジュエル）
   - 最後の引数（スコアファイル）の `\version "2.26.0"` → `2.24.3` に sed 書換えしてから本体へ。
   - `-I vendor/lilypond-songs`（util.ly 解決用）と `-I <paperスタブdir>` を常時付与。
4. **`\include "paper16.ly"` 等はどこにも無い**（mutopia で 136/47/18/1 回参照。`paper16/20/13/26.ly`）
   → 空のスタブを用意（`tools/ly-stubs/`）。言語ファイル（deutsch.ly 等）は
   `/usr/share/lilypond/2.24.3/ly/` から解決される（実測 OK）。
5. **convert-ly が直さない 2 種類の構文エラー（自前プリプロセスが必要）**
   - タグライン/フッターの `"..." + \maintainer + "..."` 文字列連結
     → 356 ファイル・373 箇所。**mutopia のみ、両面指定のファイルに限定**。
     （lilypond-songs 側は該当 0）→ 正規表現で `##f` 等に書き換え。
   - トップレベルのノート名変数への代入（`a` `b` `d` `f` = `\stem…`）
     → 13 ファイル。LilyPond 2.24 で `syntax error, unexpected NOTENAME_PITCH` →
     `未知のエスケープ文字列: \d`。変数名と参照箇所を一括リネーム。
   - 1761 contents は `\version` が無い → convert-ly 前に付与/復元。
6. **mutopia の重複 id**（2039 エントリ / 194 重複 id）
   - zip の per-part mid（例 gimo-60: `basso-1.mid`…）＝ 1 作品の別パート。
   - 決定: **ユニーク作品 1 回だけ変換**し、同じ mxl を各エントリの NNNN.mxl にコピー。
7. **ABC はファイル毎の位置マッピング**（id 検索は不可・重複 id 87 件）。
   - チャンク抽出は `text.split(/^X:/m)` 冒頭 6 ファイルに前文あり → 前文を prepend。
   - id 形式: `music-abc/<f>.abc:X:<n>` / `tunebook-abc/abc/<f>:X:<n>` / `ABC_TuneBooks/<f>:X:<n>`。
   - 全ファイルで候補数 == エントリ数 を検証済み。mid 欠損 0。
8. **zip 内 main ly の選択調査済み**: 単ルート 122 / ルート複数 181
   （a4/let 指定違い、`-midi.ly`、`score.ly`+パート、`cellosuite3_1..6` 運動、
   `basso.ly`/`score.ly` 等のパート lys → gimo-60 の mid `basso-1.mid`… と対応）。
9. **lilypond-songs**: `ly/` 197 + サブ 29、全件 `\include "util.ly"`、version 2.14.2、
   `print-page-number-check-first` を含有（convert-ly で `\if \should-print-page-number` に変換確認済）。

## リポジトリ側で必要な変更（未着手）

- `vendor/lilypond-songs.js` / `vendor/music-abc.js` / `vendor/tunebook-abc.js` /
  `vendor/ABC_TuneBooks.js` / `vendor/mutopia/listup.js` の出力先 → `docs/mid/...`
- `build.js` → `docs/mid/json/<dir>/list.json` + `docs/mxl/json/<dir>/list.json` を出力
- `annotation.js` → MIDI パスを `docs/mid/...` に
- `localize.js` → 両方の json ツリーを対象
- `build.sh` → mxl 生成ステップ追加（現在は 3 行）
- `docs/json` → `docs/mid/json` へ移動
- `src/` と `README.md` は空のスタブ。他に `docs/` を直参照するスクリプトは上記 3 件のみ。

## 作成済みプロトタイプ（リポジトリに移すのを未了）

- `/tmp/opencode/convert-ly-compat.py` → `tools/convert-ly-compat.py`
- `/tmp/opencode/lilypond-compat.sh` → `tools/lilypond-compat.sh`
- `/tmp/opencode/stubs/paper{16,20,13,26}.ly` → `tools/ly-stubs/`

## 次の手順

1. プロトタイプを `tools/` に格納。
2. mxl 生成スクリプトを作成:
   a. 源解決（mutopia RDF id→ly・zip 展開ディレクトリ＋main-ly 選択規則、
      lilypond-songs json.org 順、ABC 位置チャンク＋前文 prepend）
   b. プリプロセス（タグライン連結の書き換え、ノート名変数リネーム、`\version` 付与）
      → convert-ly（互換ラッパー経由、失敗は記録して継続判定）
   c. `ly-to-musicxml --lilypond-bin tools/lilypond-compat.sh`（`vendor/.mxl-tmp/` 上）、
      ABC は `croma xml -o`
   d. mxl zip（mimetype 先頭）
   e. 失敗ログ、mutopia 重複番号へコピー
3. mid の移動＋vendor 5 スクリプトの出力先変更。
4. `build.js` / `annotation.js` / `localize.js` / `build.sh` の json 分割対応。
5. 全件実行（見積 4〜5 時間、4 コア / 7GB）、件数検証（mid 6148 / mxl ~6147）、
   スポットチェック、`vendor/.tmp-test*` `/tmp/opencode/t2,t4,chop5*` の掃除。

## ステータス

- 調査・検証: **完了**
- 実装: **未着手**（プロトタイプは /tmp に存在）
- 全件実行: 未着手
