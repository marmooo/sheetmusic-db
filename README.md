# sheetmusic-db

楽譜データベースのビルドリポジトリ。
`docs/mid/`（MIDI）・`docs/mxl/`（MusicXML = mxl）と、
`docs/*/json/` のメタデータツリー（en/ja）を生成する。

## セットアップ

外部リポジトリは git submodule として `vendor/` 以下に管理している。

```sh
git clone --recurse-submodules <this-repo>
# すでに clone 済みの場合
git submodule update --init --recursive
```

| submodule | 用途 |
|---|---|
| `vendor/Lieder` / `vendor/StringQuartets` | OpenScore 楽譜（mscx/mxl、MIDI はこのビルドで生成） |
| `vendor/music-abc` / `vendor/tunebook-abc` / `vendor/ABC_TuneBooks` | ABC 系楽譜（mxl/mid はこのビルドで生成） |
| `vendor/lilypond-songs` | LilyPond 楽譜（**midi のみ採用**） |
| `vendor/mutopia` | Mutopia 楽譜（**midi のみ採用**。`ftp/` 配下の `.ly` から MIDI を生成。`unfinished/` は処理対象外） |
| `vendor/python-ly` | python-ly（`ly-to-musicxml` が xml-export.ily を解決するために使用） |
| `vendor/croma` | ABC → MusicXML 変換ツール（`cargo build --release` が必要） |

## ビルド

```sh
sh build.sh
```

工程:

1. OpenScore の `.mid` 生成（MuseScore で mscx/mscz → mid、`tools/generate_openscore_midi.ts`）＋ `.mid`/`.mxl` を
   パス維持で `docs/` へコピー（`tools/copy_openscore.ts`、mxl は mimetype 先頭を正規化）
2. OpenScore のスコア索引 json 再生成（`vendor/extract_openscore.ts`）
3. Mutopia の `.mid` 生成（LilyPond で `.ly` → `.mid`、`tools/generate_mutopia_midi.ts`）
   ＋ スコア索引 json 再生成（`tools/extract_mutopia.ts` → `vendor/mutopia.json`）
4. ABC 系の `.mxl` 生成（`tools/build_mxl.py`）
5. JSON ツリー生成（`docs/mid/json`・`docs/mxl/json`）
6. MIDI 由来の注釈（time / difficulty / bpm / instruments）
7. 作曲者名の en/ja ローカライズ

### mutopia の `.mid` 生成について

- **ファイル名は `.ly` と同名**（`docs/mid/mutopia/` 以下に ftp 相对パスをそのまま
  保持。旧 crawl の flat な `NNNN.mid` は廃止）。
- 1 つの `.ly` に複数の `\score` があると LilyPond は `<base>.midi` /
  `<base>-1.midi` … と別々に出す。**楽章ごとに別ファイルのまま採用**する
  （「この章節だけ聞きたい／練習したい」に対応するため。楽器別は lilypond が
  1 つの `\score` の中で既にまとめているので分けない）。
  先頭の楽章だけは従来どおり `<rel>.mid`、2 番目以降は `<rel>.m2.mid` /
  `<rel>.m3.mid` … に置く（`extract_mutopia.ts` も同じ規則で 1 楽章 1 エントリ）。
  無音の `\score`（扉絵・目次など）は書き出さない。
- **初期テンポの補正**: `\tempo "Allegro"` のように記号だけの指定は LilyPond が
  BPM を決められず、既定の **60 BPM** のまま MIDI に書かれる（全 MIDI の約半数が
  该当し、Allegro の序曲が29分で再生されるなど実害が大きい）。そこで最初の
  `\tempo` が記号だけの曲に限り、用語→BPM の対応表（`TEMPO_WORD_BPM`）で
  既定値を置き換える。数値指定（`\tempo 4=132`）や `\tempo` 無しには触らない。
  既存ファイルは `--tempo-fix` で lilypond を回さずに補正できる。
- 生成は冪等（既存の `.mid` はスキップ）。失敗は
  `mutopia-midi-failures.log` に記録され、ビルドは止まらない。
- **採否判定は終了コードを見ない**（null バックエンドは正常終了でも exit 1 を返す）。
  次のすべてを満たすときだけ成功:
  1. `.mid` が 1 つ以上ある（`\score` 数の推定は `countScoresDeep`
     による近似で、未使用変数の中身や音を生まない `\score` も数えてしまう。
     実測 KnjzeF は 3 数えて 2、BuxtehudeD は 32 数えて 30。1・2・3 を満たして
     いるのに欠落だけで弾くと取り終えた MIDI を捨てることになるので、
     **欠落は警告のみ**にして採用する。超過も同様に警告のみ）
  2. 各 `.mid` が 0 バイトでない
  3. SMF に note-on が 1 つ以上ある
  失敗した場合は `null` → `full`（PDF 生成する）の順で 2 回試行し、ログには
  **どちらの試行がなぜ不合格だったか**を併記する。

  `fatal error` やソース側の `: error:` 行は**採否に使わない**。LilyPond は版面
  側のエラーで fatal error を出しつつ MIDI は最後まで出力することがある
  （実測: ClementiM O42 は `#'self-alignment-X` が 2.24 で Guile エラーになる
  のに 76 個の .midi を生成。失敗はレイアウト側だけで音楽本体は成功）。この
  階層を信じると取り終えた MIDI を捨てることになるので、エラーがあっても
  1・2・3 を満たせば採用し、エラーを無視して採用した main はログに列挙する。
  旧来の厳格判定は `--strict-errors` で再現できる（デバッグ用）。
- 前処理（BOM/CRLF・旧構文の正規化・`convert-ly`・`\midi` 注入・Scheme shim）は
  `vendor/.mutopia-tmp/tree/` にキャッシュされる（`.gitignore` 済み）。
  ツールを変更したら `deno run -A tools/generate_mutopia_midi.ts --reprepare`。
- 古い `.ly` は LilyPond 2.24 でそのままでは弾かれるので、`preprocess()` で
  可能な限り読み替える（音には影響しない範囲に限定）:
  - `define-music-function (parser location …)` から `parser` / `location` を除去
  - `\partCombine*Once` → 非 `Once` 版、`\RemoveEmptyStaffContext` →
    `\RemoveAllEmptyStaves`、`\fermataMarkup` → `\fermata`
  - ノートのタイ `b4-|` → `b4~|`（`-` は 2.24 ではコードのタイ専用）
  - `q = …` を再定義しているファイルの `\q` → `\qp`（`q` は chord repetition の
    予約語になった）
  - `\new|context Ctx = "name"` 直後の music を `{ }` で囲む
  - `#{ … #}` の入れ子 `#( … )` から `$arg` を外す／`\include #(string-append …)`
    の文字列変数を展開する（`#( … )` はトップレベルの代入も `$arg` も参照できない）
  - `ly:parser-lookup parser X` → `ly:parser-lookup X`、`unfold-repeats` を 2 引数に
  - `\setTextCresc` / `\setTextDim` は corpus どこにも定義が無いので空イベントを注入
  - `default-auto-beam-settings` / `ly:align-interface::calc-max-stretch` は 2.24 で
    消えているので既定値に置換（いずれも beams・行間の話で MIDI には無関係）
- 手元だけ実行する場合:
  ```sh
  deno run -A tools/generate_mutopia_midi.ts --workers 4   # 全曲（nproc=4 で約2〜3時間）
  deno run -A tools/generate_mutopia_midi.ts --filter k130 # 部分実行
  deno run -A tools/generate_mutopia_midi.ts --tempo-fix   # 既存 .mid の初期テンポのみ補正（lilypond 不要）
  deno run -A tools/extract_mutopia.ts                     # json のみ更新
  ```
- `extract_mutopia.ts` は **再生できない MIDI を索引に含めない**
  （SMF として parse でき、note-on が 1 つ以上あること。1 楽章ごとに判定）。
  該当 main は `bad-mid` として報告される。
- 新しく作曲家名が増えたら `composer.tsv` に行を足す
  （`localize.js` は未登録名を `composer` から削除する。
  読みが無ければ `名前<TAB>名前` の同一行でよい＝既存 703 行のうち
  421 行が同じ形式）。

## 必要環境

- **deno** … メインツール一式（`tools/*.ts`・`build.js`・`annotation.js`・`localize.js`）
- **python3** … ABC 系 mxl 生成（`tools/build_mxl.py`、python-ly 依存）と
  mutopia の `.ly` 書き換え（`tools/convert-ly-compat.py`＝LilyPond 同梱の `convert-ly` 実行）
- **LilyPond 2.24** … ABC 系 mxl 生成（`tools/build_mxl.py`）と
  **mutopia の `.mid` 生成に必須**（`lilypond` が PATH に必要。
  `apt install lilypond` 等。`LC_ALL=C` で実行するためログ判定が安定）
- **MuseScore（mscore）** … OpenScore Lieder / StringQuartets の `.mid` 生成に必須:

  | 導入方法 | 手順 |
  |---|---|
  | AppImage（推奨・リポジトリには**含められない**） | https://musescore.org/download から公式 AppImage を取得し `tools/*.AppImage` に配置（`.gitignore` 済み）。FUSE 無し環境では初回に自動展開して実行 |
  | パッケージマネージャ | `apt install musescore` / `snap install musescore` 等 |
  | 手元のパス | `MSCORE=/path/to/mscore sh build.sh` |

  mscore が無い場合は**警告のみでビルドは継続**する（該当 `.mid` は生成されず、
  StringQuartets は mxl のみ・Lieder は一部 mxl のみのリストになる。mxl 自体は影響なし）。

## 成果物の採用方針

- mxl 採用: ABC 系（`music-abc` / `tunebook-abc` / `ABC_TuneBooks`）＋
  OpenScore 系（`Lieder` / `StringQuartets`、MuseScore 出力で高忠実度）
- LilyPond 系 `mutopia` / `lilypond-songs` は **midi のみ採用（mxl 不採用）** —
  `ly-to-musicxml` 出力が楽譜アプリの品質基準を満たさないため（詳細は `MXL-STATUS.md`）
