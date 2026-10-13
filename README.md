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
| `vendor/hauptstimme` | OpenScore Orchestra コーパス（交響曲・Mass など。配布元リポジトリ名のまま `vendor/hauptstimme`。**注釈を抜いた mxl ＋ midi を採用**） |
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
4. OpenScore Orchestra（`vendor/hauptstimme` から取得）の `.mxl`（注釈抜き）と
   `.mid` 生成（`tools/build_openscore_orchestra.ts` → `docs/{mxl,mid}/OpenScoreOrchestra/`）
5. ABC 系の `.mxl` 生成（`tools/build_mxl.py`）
6. JSON ツリー生成（`docs/mid/json`・`docs/mxl/json`）
7. MIDI 由来の注釈（time / difficulty / bpm / instruments）
8. 作曲者名の en/ja ローカライズ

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
- **二重 `\midi` による重複を畳む**: 前処理はリテラルの `\midi` を持たない
  `\score` に `\midi { }` を注入するが、Mutopia の一部テンプレート
  （`part.ily` 等）は `\score { … \include \incmidi }` と **include 経由**で
  `\midi` を持っている。二重になった `\score` は LilyPond が**同じ音楽をテンポ
  違いで 2 ファイル**出力してしまう（実測: `\midi {}` + `\midi {\tempo 4=160}`
  → `t.midi`(60BPM) と `t-1.midi`(160BPM)、ノートは完全一致）。その結果、楽章
  番号がずれていた（Mendelssohn O42 の corni.ly は 4 楽章のに 8 ファイル、
  `.m2.mid` が `.mid` の重複だった）。そこで**ノート内容が一致する連続出力を
  1 つに畳み、テンポが明示されている側（= ソース由来の `\midi`）を残して
  連番を詰め直す**。生成時だけでなく、スキップされる既出力に対しても同じ処理が
  回る（冪等。ログに `deduped N duplicate .mid` と出る）。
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

### 著作権判定（born / died）の扱い

索引の採否は `build.js` の `filterCopyright`（没年 1925 以降は除外、JP は 1968）。
「1925 年以前に死亡した著作者＝パブリックドメイン」という国内の運用＝
**戦時加算を織り込んだ安全側のしきい値**で判定する。上流が CC0 / Public Domain
と宣言していても、生没年があればこのゲートにかける（生没年の無いエントリだけ
上流の宣言に従う）。方針は次のとおり。

- **生没年は「確認できるものだけ」入れる**。確認できない人物は未記載のまま残して
  索引に載せる（削除しない）。塞ぐべきは「没年が 1926 年以降なのに生没年が無くて
  ゲートをすり抜ける」ケース。
- mutopia の `.ly` は composer が `"D.Buxtehude"` のような**略記のまま生没年を
  持たない**ことがある（実測 113 件）。ftp の第 1 コンポーネントが Mutopia の
  composer コードなので、`extract_mutopia.ts` が**姓が一致する限り**そこから
  正規表記と生没年を補う（`tools/mutopia_composers*.json`）。
  残る未記載 137 件（Benjamin Blake 56・R. B. Hall 34・Domenico Caudioso 15・
  Vito Ugolino 15 ほか）は生没年を確認できなかったため未記載＝現状維持。
- lilypond-songs は上流に生没年が付いているので判定済み。Sibelius（1957 没）・
  Vincent Scotto（1952 没）・Kerry Mills（1948 没）など **10 作曲者が 1926 年以降の
  没年**で索引から外れている。John Frederick Bridge（1924 没）等は採用される。
- ABC 系（`music-abc` / `tunebook-abc` / `ABC_TuneBooks`）は Traditional・無名・
  古代の作品のみで、生没年を記入できる対象が無い。
- 作曲者名が `composer.tsv` に無いと `localize.js` が表示から削除する。
  lilypond-songs で採用される 3 作曲者（J. F. Bridge / J. L. Röckel /
  C. B. Lawlor）の行を追加した。
- 索引から外れた曲の**ファイルは `docs/` に残す**（既存ポリシー）。URL を知って
  いれば取れるが索引に載らないので基本的には使えない。権利上の問題が解けたら
  索引（`docs/*/json/**/en.json`・`ja.json`）を直すだけで戻せる。

### OpenScore Orchestra（`vendor/hauptstimme`）の取り込みについて

- コレクション id は **`OpenScoreOrchestra`**（`docs/{mxl,mid}/OpenScoreOrchestra/`、
  索引は `vendor/OpenScoreOrchestra.json`）。配布元リポジトリ
  `markGotham/hauptstimme` には **「OpenScore Orchestra」（管弦楽スコアのコーパス）と
  「Hauptstimme」（主旋律の human 注釈）の 2 つのデータセットが同梱**されており、
  このビルドが取り込むのはスコア側の OpenScore Orchestra のみ。
  つまり「OpenScore の第 3 本目のコーパスを、注釈を除いて使う」形なので
  コレクション名もコーパス名に合わせている（論文/DOI: doi:10.5281/zenodo.15425749）。
  サブモジュールのパスは配布元リポジトリ名のまま `vendor/hauptstimme`。
- 対象は `vendor/hauptstimme/data/` 以下の `.mxl` **96 曲**
  （Beethoven 37 / Bach 30 / Brahms 17 / Bruckner 5 / Beach 4 /
  Boulanger・Haydn・Schubert 各 1。1 曲＝1 楽章で、同じ作品の楽章は別ファイル）。
- 上流は主旋律（hauptstimme）の指定を**赤い歌詞**
  `<lyric color="#FF0000">…</lyric>` としてスコアに重ねている（96 曲で 7,893 件）。
  ライセンスが本体と異なる（**スコア本体 = CC0 / 注釈 = CC-By-SA**）ので、
  **赤 lyric だけを取り除いた .mxl を配布**する。色つき lyric は注釈だけで、
  それ以外に `color` 属性を持つ要素は無く、実歌詞 20,083 件は無着色のまま無改変。
  注釈由来の `_melody.mxl` / `*.csv` / `*.mm.json` / `*.mscz` は取り込まない。
- **midi は注釈を抜いた mxl から生成する**（＝CC0）。注釈入りの上流データから
  作った MIDI と音が同一であることを確認済み（楽章を指定して note 数・
  終端 tick・先頭 3 音が一致することを 4 曲で実測。MuseScore は歌詞を
  MIDI に持ち込まない）。
- パスは `docs/{mxl,mid}/OpenScoreOrchestra/<作曲者>/<作品>/<ファイル>.mxl|.mid`。
  上流の「楽章」階層は省いている（ファイル名が `Beethoven_Op.36_1.mxl` のように
  一意で自己説明的だから。上流の basename は 96 件すべて一意）。
- 索引のタイトルは `作品名, 作品番号 (楽章番号). 楽章名`
  （例 `Symphony No.2, Op.36 (1). Adagio molto - Allegro con brio`）。
  上流には movement-number / movement-title が入れ替わっている曲があるので
  （B Minor Mass の一部）数字かどうかで戻している。
- 他コーパスと揃えて `born` / `died` を**全件に付与**している。採否は上流の
  ライセンス宣言（CC0）ではなく、サイト共通の **`build.js` の生没年ゲート**
  （`filterCopyright`：没年 1925 以降は除外、JP は 1968）で決める。
  「1925 年以前に死亡した著作者＝パブリックドメイン」という国内の運用
  （戦時加算を織り込んだ安全側のしきい値）に合わせているので、上流作者が
  戦時加算に気づいていなくてもそこは塞がっている。
  その結果 **Amy Beach（1867–1944）の 4 楽章が索引から外れる**（ファイルは
  `docs/` に残る。Lieder が同じ理由で 332 件、mutopia が 176 件外れているのと
  同じ扱い）。残り 7 作曲者はすべて 1918 年以前の没年で全件採用される。
- `tools/build_openscore_orchestra.ts` は冪等（生成済みの `.mxl` / `.mid` はスキップ、
  `--force` で作り直し）。**音の出ない MIDI は残さず索引にも載せない**。
  mscore が無い環境では `.mxl` だけ作られる。
- 実測は全 96 曲が変換成功。最短 2 秒は Brandenburg Concerto No.3 の第 2 楽章
  （和音 2 発の本物の短さ）、合計 693 分・中央値 5 分 44 秒・最長 23 分 58 秒。

## 必要環境

- **deno** … メインツール一式（`tools/*.ts`・`build.js`・`annotation.js`・`localize.js`）
- **python3** … ABC 系 mxl 生成（`tools/build_mxl.py`、python-ly 依存）と
  mutopia の `.ly` 書き換え（`tools/convert-ly-compat.py`＝LilyPond 同梱の `convert-ly` 実行）
- **LilyPond 2.24** … ABC 系 mxl 生成（`tools/build_mxl.py`）と
  **mutopia の `.mid` 生成に必須**（`lilypond` が PATH に必要。
  `apt install lilypond` 等。`LC_ALL=C` で実行するためログ判定が安定）
- **MuseScore（mscore）** … OpenScore Lieder / StringQuartets と OpenScore Orchestra の
  `.mid` 生成に必須:

  | 導入方法 | 手順 |
  |---|---|
  | AppImage（推奨・リポジトリには**含められない**） | https://musescore.org/download から公式 AppImage を取得し `tools/*.AppImage` に配置（`.gitignore` 済み）。FUSE 無し環境では初回に自動展開して実行し、展開済みの AppRun（`vendor/.mxl-tmp/mscore/`）を以後は優先して使う（`--version` 探索は環境によって揺れるので 3 回まで再試行する） |
  | パッケージマネージャ | `apt install musescore` / `snap install musescore` 等 |
  | 手元のパス | `MSCORE=/path/to/mscore sh build.sh` |

  mscore が無い場合は**警告のみでビルドは継続**する（該当 `.mid` は生成されず、
  StringQuartets は mxl のみ・Lieder は一部 mxl のみ・OpenScore Orchestra も mxl のみの
  リストになる。mxl 自体は影響なし）。

## 成果物の採用方針

- mxl 採用: ABC 系（`music-abc` / `tunebook-abc` / `ABC_TuneBooks`）＋
  OpenScore 系（`Lieder` / `StringQuartets` / `OpenScoreOrchestra`、MuseScore 出力で高忠実度。
  `OpenScoreOrchestra` のみ**注釈（主旋律指定、ライセンスが本体 CC0 と異なる CC-By-SA）を
  抜いた** mxl を配布する）
- LilyPond 系 `mutopia` / `lilypond-songs` は **midi のみ採用（mxl 不採用）** —
  `ly-to-musicxml` 出力が楽譜アプリの品質基準を満たさないため（詳細は `MXL-STATUS.md`）
