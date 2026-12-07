# sheetmusic-db

楽譜データベースのビルドリポジトリ。 `docs/mid/`（MIDI）・`docs/mxl/`（MusicXML
= mxl）と、 `docs/*/json/` のメタデータツリー（en/ja）を生成する。

## セットアップ

外部リポジトリは git submodule として `vendor/` 以下に管理している。

```sh
git clone --recurse-submodules <this-repo>
# すでに clone 済みの場合
git submodule update --init --recursive
```

| submodule                                                           | 用途                                                                                                                                                                                                                       |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vendor/Lieder` / `vendor/StringQuartets`                           | OpenScore 楽譜（mscx/mxl、MIDI はこのビルドで生成）                                                                                                                                                                        |
| `vendor/music-abc` / `vendor/tunebook-abc` / `vendor/ABC_TuneBooks` | ABC 系楽譜（mxl/mid はこのビルドで生成）                                                                                                                                                                                   |
| `vendor/lilypond-songs`                                             | LilyPond 楽譜（**midi のみ採用**）                                                                                                                                                                                         |
| `vendor/mutopia`                                                    | Mutopia 楽譜（**midi のみ採用**。`ftp/` 配下の `.ly` から MIDI を生成。`unfinished/` は処理対象外）                                                                                                                        |
| `vendor/hauptstimme`                                                | OpenScore Orchestra コーパス（交響曲・Mass など。配布元リポジトリ名のまま `vendor/hauptstimme`。**注釈を抜いた mxl ＋ midi を採用**）                                                                                      |
| `vendor/humdrum-polish-scores`                                      | ポーランドの図書館所蔵スコア（Humdrum **kern、約 8,900 曲、CC-BY-4.0。**mxl ＋ midi を採用**）                                                                                                                             |
| `vendor/humdrum-chopin-first-editions`                              | ショパン作品の初版スコア（Humdrum **kern、512 曲、CC-BY-4.0。**mxl ＋ midi を採用**）                                                                                                                                      |
| `vendor/doi-10.18130-v3-c4rd06.zip`                                 | Public Domain Song Anthology（UVA Dataverse、**CC0、348 曲の MusicXML**。submodule ではなく**手で置く配布 zip**（約 49MB、`.gitignore` 済み）。入手先と置き場所は README の PDSA 節参照。**mxl ＋ midi を採用**）          |
| `vendor/gregobasecorpus-v0.4.zip`                                   | GregoBaseCorpus（GregoBase の gabc 楽譜 9,130 曲のアーカイブ、**CC0**。submodule ではなく**手で置く配布 zip**（約 32MB、`.gitignore` 済み）。入手先と置き場所は README の gregobasecorpus 節参照。**mxl ＋ midi を採用**） |
| `vendor/humlib`                                                     | Humdrum ツール集（`sic`＝sic 訂正の適用、`shed`＝spine 整形）。上流の makeMidi と同じ工程に必要                                                                                                                            |
| `vendor/humextra`                                                   | Humdrum ツール集（`hum2xml`＝**kern → MusicXML 変換に必須**）                                                                                                                                                              |
| `vendor/verovio`                                                    | 記譜法レンダラ（`verovio`＝**kern → MIDI 変換に必須**。リソースも同梱）                                                                                                                                                    |
| `vendor/python-ly`                                                  | python-ly（`ly-to-musicxml` が xml-export.ily を解決するために使用）                                                                                                                                                       |
| `vendor/croma`                                                      | ABC → MusicXML 変換ツール（`cargo build --release` が必要）                                                                                                                                                                |

## ビルド

```sh
sh build.sh
```

工程:

1. OpenScore の `.mid` 生成（MuseScore で mscx/mscz →
   mid、`tools/generate_openscore_midi.ts`）＋ `.mid`/`.mxl` を パス維持で
   `docs/` へコピー（`tools/copy_openscore.ts`、mxl は mimetype 先頭を正規化）
2. OpenScore のスコア索引 json 再生成（`vendor/extract_openscore.ts`）
3. Mutopia の `.mid` 生成（LilyPond で `.ly` →
   `.mid`、`tools/generate_mutopia_midi.ts`） ＋ スコア索引 json
   再生成（`tools/extract_mutopia.ts` → `vendor/mutopia.json`）
4. OpenScore Orchestra（`vendor/hauptstimme` から取得）の `.mxl`（注釈抜き）と
   `.mid` 生成（`tools/build_openscore_orchestra.ts` →
   `docs/{mxl,mid}/OpenScoreOrchestra/`）
5. humdrum 系コーパス（polish-scores＝ポーランド図書館所蔵 8,918 曲／
   chopin-first-editions＝ショパン初版 512 曲、いずれも CC-BY-4.0）の `.mid` と
   `.mxl` 生成（`tools/build_humtools.sh` で vendor 内に
   sic/shed/hum2xml/verovio をビルド →
   `tools/build_humdrum_polish.ts --collection <id>` →
   `docs/{mxl,mid}/<collection>/`）
6. Public Domain Song Anthology（UVA Dataverse、CC0、348 曲）の `.mxl`（zip 内の
   MusicXML を再パック）と `.mid`（MuseScore）生成 （`tools/build_pdsa.ts` →
   `docs/{mxl,mid}/PublicDomainSongAnthology/`）
7. GregoBaseCorpus（GregoBase の gabc 楽譜 9,130 曲、CC0）の `.mxl` と `.mid`
   生成（`tools/build_gregobase.ts` が自前の gabc パーサ `tools/gabc.ts` で
   MusicXML／SMF を直接書き出し → `docs/{mxl,mid}/gregobasecorpus/`）
8. ABC 系の `.mxl` 生成（`tools/build_mxl.py`）
9. JSON ツリー生成（`docs/mid/json`・`docs/mxl/json`）
10. MIDI 由来の注釈（time / difficulty / bpm / instruments）
11. 作曲者名の en/ja ローカライズ

### mutopia の `.mid` 生成について

- **ファイル名は `.ly` と同名**（`docs/mid/mutopia/` 以下に ftp
  相对パスをそのまま 保持。
- 1 つの `.ly` に複数の `\score` があると LilyPond は `<base>.midi` /
  `<base>-1.midi` … と別々に出す。**楽章ごとに別ファイルのまま採用**する
  （「この章節だけ聞きたい／練習したい」に対応するため。楽器別は lilypond が 1
  つの `\score` の中で既にまとめているので分けない）。
  先頭の楽章だけは従来どおり `<rel>.mid`、2 番目以降は `<rel>.m2.mid` /
  `<rel>.m3.mid` … に置く（`extract_mutopia.ts` も同じ規則で 1 楽章 1
  エントリ）。 無音の `\score`（扉絵・目次など）は書き出さない。
- **二重 `\midi` による重複を畳む**: 前処理はリテラルの `\midi` を持たない
  `\score` に `\midi { }` を注入するが、Mutopia の一部テンプレート （`part.ily`
  等）は `\score { … \include \incmidi }` と **include 経由**で `\midi`
  を持っている。二重になった `\score` は LilyPond が**同じ音楽をテンポ 違いで 2
  ファイル**出力してしまう（実測: `\midi {}` + `\midi {\tempo 4=160}` →
  `t.midi`(60BPM) と `t-1.midi`(160BPM)、ノートは完全一致）。その結果、楽章
  番号がずれていた（Mendelssohn O42 の corni.ly は 4 楽章のに 8 ファイル、
  `.m2.mid` が `.mid` の重複だった）。そこで**ノート内容が一致する連続出力を 1
  つに畳み、テンポが明示されている側（= ソース由来の `\midi`）を残して
  連番を詰め直す**。生成時だけでなく、スキップされる既出力に対しても同じ処理が
  回る（冪等。ログに `deduped N duplicate .mid` と出る）。
- **初期テンポの補正**: `\tempo "Allegro"` のように記号だけの指定は LilyPond が
  BPM を決められず、既定の **60 BPM** のまま MIDI に書かれる（全 MIDI の約半数が
  该当し、Allegro の序曲が29分で再生されるなど実害が大きい）。そこで最初の
  `\tempo` が記号だけの曲に限り、用語→BPM の対応表（`TEMPO_WORD_BPM`）で
  既定値を置き換える。数値指定（`\tempo 4=132`）や `\tempo` 無しには触らない。
  既存ファイルは `--tempo-fix` で lilypond を回さずに補正できる。
- 生成は冪等（既存の `.mid` はスキップ）。失敗は `mutopia-midi-failures.log`
  に記録され、ビルドは止まらない。
- **採否判定は終了コードを見ない**（null バックエンドは正常終了でも exit 1
  を返す）。 次のすべてを満たすときだけ成功:
  1. `.mid` が 1 つ以上ある（`\score` 数の推定は `countScoresDeep`
     による近似で、未使用変数の中身や音を生まない `\score` も数えてしまう。 実測
     KnjzeF は 3 数えて 2、BuxtehudeD は 32 数えて 30。1・2・3 を満たして
     いるのに欠落だけで弾くと取り終えた MIDI を捨てることになるので、
     **欠落は警告のみ**にして採用する。超過も同様に警告のみ）
  2. 各 `.mid` が 0 バイトでない
  3. SMF に note-on が 1 つ以上ある 失敗した場合は `null` → `full`（PDF
     生成する）の順で 2 回試行し、ログには
     **どちらの試行がなぜ不合格だったか**を併記する。

  `fatal error` やソース側の `: error:` 行は**採否に使わない**。LilyPond は版面
  側のエラーで fatal error を出しつつ MIDI は最後まで出力することがある （実測:
  ClementiM O42 は `#'self-alignment-X` が 2.24 で Guile エラーになる のに 76
  個の .midi を生成。失敗はレイアウト側だけで音楽本体は成功）。この
  階層を信じると取り終えた MIDI を捨てることになるので、エラーがあっても 1・2・3
  を満たせば採用し、エラーを無視して採用した main はログに列挙する。
  旧来の厳格判定は `--strict-errors` で再現できる（デバッグ用）。
- 前処理（BOM/CRLF・旧構文の正規化・`convert-ly`・`\midi` 注入・Scheme shim）は
  `vendor/.mutopia-tmp/tree/` にキャッシュされる（`.gitignore` 済み）。
  ツールを変更したら `deno run -A tools/generate_mutopia_midi.ts --reprepare`。
- 古い `.ly` は LilyPond 2.24 でそのままでは弾かれるので、`preprocess()` で
  可能な限り読み替える（音には影響しない範囲に限定）:
  - `define-music-function (parser location …)` から `parser` / `location`
    を除去
  - `\partCombine*Once` → 非 `Once` 版、`\RemoveEmptyStaffContext` →
    `\RemoveAllEmptyStaves`、`\fermataMarkup` → `\fermata`
  - ノートのタイ `b4-|` → `b4~|`（`-` は 2.24 ではコードのタイ専用）
  - `q = …` を再定義しているファイルの `\q` → `\qp`（`q` は chord repetition の
    予約語になった）
  - `\new|context Ctx = "name"` 直後の music を `{ }` で囲む
  - `#{ … #}` の入れ子 `#( … )` から `$arg`
    を外す／`\include #(string-append …)` の文字列変数を展開する（`#( … )`
    はトップレベルの代入も `$arg` も参照できない）
  - `ly:parser-lookup parser X` → `ly:parser-lookup X`、`unfold-repeats` を 2
    引数に
  - `\setTextCresc` / `\setTextDim` は corpus
    どこにも定義が無いので空イベントを注入
  - `default-auto-beam-settings` / `ly:align-interface::calc-max-stretch` は
    2.24 で 消えているので既定値に置換（いずれも beams・行間の話で MIDI
    には無関係）
- 手元だけ実行する場合:
  ```sh
  deno run -A tools/generate_mutopia_midi.ts --workers 4   # 全曲（nproc=4 で約2〜3時間）
  deno run -A tools/generate_mutopia_midi.ts --filter k130 # 部分実行
  deno run -A tools/generate_mutopia_midi.ts --tempo-fix   # 既存 .mid の初期テンポのみ補正（lilypond 不要）
  deno run -A tools/extract_mutopia.ts                     # json のみ更新
  ```
- `extract_mutopia.ts` は **再生できない MIDI を索引に含めない** （SMF として
  parse でき、note-on が 1 つ以上あること。1 楽章ごとに判定）。 該当 main は
  `bad-mid` として報告される。
- 新しく作曲家名が増えたら `composer.tsv` に行を足す （`localize.js`
  は未登録名を `composer` から削除する。 読みが無ければ `名前<TAB>名前`
  の同一行でよい＝既存 703 行のうち 421 行が同じ形式）。

### 著作権判定（born / died）の扱い

索引の採否は `build.js` の `filterCopyright`（没年 1925 以降は除外、JP は
1968）。 「1925 年以前に死亡した著作者＝パブリックドメイン」という国内の運用＝
**戦時加算を織り込んだ安全側のしきい値**で判定する。上流が CC0 / Public Domain
と宣言していても、生没年があればこのゲートにかける（生没年の無いエントリだけ
上流の宣言に従う）。方針は次のとおり。

- **生没年は「確認できるものだけ」入れる**。確認できない人物は未記載のまま残して
  索引に載せる（削除しない）。塞ぐべきは「没年が 1926 年以降なのに生没年が無くて
  ゲートをすり抜ける」ケース。
- mutopia の `.ly` は composer が `"D.Buxtehude"` のような**略記のまま生没年を
  持たない**ことがある（実測 113 件）。ftp の第 1 コンポーネントが Mutopia の
  composer コードなので、`extract_mutopia.ts` が**姓が一致する限り**そこから
  正規表記と生没年を補う（`tools/mutopia_composers*.json`）。 残る未記載 137
  件（Benjamin Blake 56・R. B. Hall 34・Domenico Caudioso 15・ Vito Ugolino 15
  ほか）は生没年を確認できなかったため未記載＝現状維持。
- lilypond-songs は上流に生没年が付いているので判定済み。Sibelius（1957 没）・
  Vincent Scotto（1952 没）・Kerry Mills（1948 没）など **10 作曲者が 1926
  年以降の 没年**で索引から外れている。John Frederick Bridge（1924
  没）等は採用される。
- ABC 系（`music-abc` / `tunebook-abc` / `ABC_TuneBooks`）は Traditional・無名・
  古代の作品のみで、生没年を記入できる対象が無い。
- 作曲者名が `composer.tsv` に無いと `localize.js` が表示から削除する。
  lilypond-songs で採用される 3 作曲者（J. F. Bridge / J. L. Röckel / C. B.
  Lawlor）の行を追加した。
- 索引から外れた曲の**ファイルは `docs/` に残す**（既存ポリシー）。URL を知って
  いれば取れるが索引に載らないので基本的には使えない。権利上の問題が解けたら
  索引（`docs/*/json/**/en.json`・`ja.json`）を直すだけで戻せる。

### OpenScore Orchestra（`vendor/hauptstimme`）の取り込みについて

- コレクション id は
  **`OpenScoreOrchestra`**（`docs/{mxl,mid}/OpenScoreOrchestra/`、 索引は
  `vendor/OpenScoreOrchestra.json`）。配布元リポジトリ `markGotham/hauptstimme`
  には **「OpenScore Orchestra」（管弦楽スコアのコーパス）と
  「Hauptstimme」（主旋律の human 注釈）の 2
  つのデータセットが同梱**されており、 このビルドが取り込むのはスコア側の
  OpenScore Orchestra のみ。 つまり「OpenScore の第 3
  本目のコーパスを、注釈を除いて使う」形なので
  コレクション名もコーパス名に合わせている（論文/DOI:
  doi:10.5281/zenodo.15425749）。 サブモジュールのパスは配布元リポジトリ名のまま
  `vendor/hauptstimme`。
- 対象は `vendor/hauptstimme/data/` 以下の `.mxl` **96 曲** （Beethoven 37 /
  Bach 30 / Brahms 17 / Bruckner 5 / Beach 4 / Boulanger・Haydn・Schubert 各
  1。1 曲＝1 楽章で、同じ作品の楽章は別ファイル）。
- 上流は主旋律（hauptstimme）の指定を**赤い歌詞**
  `<lyric color="#FF0000">…</lyric>` としてスコアに重ねている（96 曲で 7,893
  件）。 ライセンスが本体と異なる（**スコア本体 = CC0 / 注釈 =
  CC-By-SA**）ので、 **赤 lyric だけを取り除いた .mxl を配布**する。色つき lyric
  は注釈だけで、 それ以外に `color` 属性を持つ要素は無く、実歌詞 20,083
  件は無着色のまま無改変。 注釈由来の `_melody.mxl` / `*.csv` / `*.mm.json` /
  `*.mscz` は取り込まない。
- **midi は注釈を抜いた mxl から生成する**（＝CC0）。注釈入りの上流データから
  作った MIDI と音が同一であることを確認済み（楽章を指定して note 数・ 終端
  tick・先頭 3 音が一致することを 4 曲で実測。MuseScore は歌詞を MIDI
  に持ち込まない）。
- パスは
  `docs/{mxl,mid}/OpenScoreOrchestra/<作曲者>/<作品>/<ファイル>.mxl|.mid`。
  上流の「楽章」階層は省いている（ファイル名が `Beethoven_Op.36_1.mxl` のように
  一意で自己説明的だから。上流の basename は 96 件すべて一意）。
- 索引のタイトルは `作品名, 作品番号 (楽章番号). 楽章名` （例
  `Symphony No.2, Op.36 (1). Adagio molto - Allegro con brio`）。 上流には
  movement-number / movement-title が入れ替わっている曲があるので （B Minor Mass
  の一部）数字かどうかで戻している。
- 他コーパスと揃えて `born` / `died` を**全件に付与**している。採否は上流の
  ライセンス宣言（CC0）ではなく、サイト共通の **`build.js` の生没年ゲート**
  （`filterCopyright`：没年 1925 以降は除外、JP は 1968）で決める。 「1925
  年以前に死亡した著作者＝パブリックドメイン」という国内の運用
  （戦時加算を織り込んだ安全側のしきい値）に合わせているので、上流作者が
  戦時加算に気づいていなくてもそこは塞がっている。 その結果 **Amy
  Beach（1867–1944）の 4 楽章が索引から外れる**（ファイルは `docs/`
  に残る。Lieder が同じ理由で 332 件、mutopia が 176 件外れているのと
  同じ扱い）。残り 7 作曲者はすべて 1918 年以前の没年で全件採用される。
- `tools/build_openscore_orchestra.ts` は冪等（生成済みの `.mxl` / `.mid`
  はスキップ、 `--force` で作り直し）。**音の出ない MIDI
  は残さず索引にも載せない**。 mscore が無い環境では `.mxl` だけ作られる。
- 実測は全 96 曲が変換成功。最短 2 秒は Brandenburg Concerto No.3 の第 2 楽章
  （和音 2 発の本物の短さ）、合計 693 分・中央値 5 分 44 秒・最長 23 分 58 秒。

### humdrum-polish-scores（`vendor/humdrum-polish-scores`）の取り込みについて

- コレクション id は
  **`humdrum-polish-scores`**（`docs/{mxl,mid}/humdrum-polish-scores/`、 索引は
  `vendor/humdrum-polish-scores.json`）。配布元
  https://github.com/pl-wnifc/humdrum-polish-scores は、 Chopin
  Institute（NIFC）の 「Heritage of Polish Music in Open
  Access」プロジェクト（polishscores.org）の スコア転写を Humdrum
  形式で公開したもの（Lead: Marcin Konik / 技術 Lead: Craig Stuart
  Sapp、**CC-BY-4.0**、DOI: 10.5281/zenodo.7118989）。 転写物が CC-BY
  なので**帰属表示が必須** — `docs/collections.json` の maintainer / web /
  license、mxl 内の `<rights>`（`!!!YEC`＝Copyright NIFC と
  `!!!YEM`＝CC-BY-4.0）、本 README で明示する。原資料スキャンは各図書館の所蔵。
- 対象は **8,918 曲**（RISM シグルム＝図書館ごとに 1 ディレクトリ、25 シグルム。
  最大は pl-kk 2,233・pl-wtm 1,604・pl-cz 1,377・pl-sa 1,397 曲）。 形式は
  Humdrum `**kern`（歌詞 `**text`・強弱 `**dynam`・指法 `**fing` の spine
  を併せ持つ）。
- 上流は**外交的版**（原資料の誤りをそのまま保持し、正すべき箇所を `LO:SIC` に
  併記）で配布している。上流 README の `makeMidi` と同じ工程で変換する:
  1. `sic -s`（humlib）で sic 訂正を適用
  2. `shed -ke 's/^(rep|tremolo)$//I; s/yy//g'`（humlib）で rep / tremolo spine
     の 除去と `**kernyy` → `**kern` の修正
  3. `verovio --stdin -t midi` で `.mid`（verovio）
  4. `hum2xml`（humextra）で MusicXML → `.mxl`
- **変換に失敗した曲は 4 段階で作り直す**:
  転写由来の壊れトークン（音名なしトークン・ 音名なしグレースノート・special
  rhythm を含む無音名トークン・`yy` 編集訂正 マーカー・破損した null
  トークン・未対応の反復バーライン・`*>` セクション記号・ 和音の末尾スペース）は
  hum2xml を exit(1)（`Divisions error` 等）、verovio を
  セグフォルト（exit=139）や無音 MIDI に追いやる。`sanitizeKern`
  （tools/build_humdrum_polish.ts 内、**kern 列だけを spine 追跡して修復）を
  用いて **sic 訂正版 → 壊れトークン修復版 → 外交的版（元データ）→ 外交的版＋
  壊れトークン修復** の順に試し、変換できるまで落とさない。sic 訂正自体が
  running status を崩してリズム整合エラーを出す曲（訂正前は正常）は 4 段階目で
  救済される。全曲の実績は **.mxl 8,918 曲（欠落 0）**、**.mid 8,917 曲 （残り 1
  曲は下記の時系列修復不能で mxl-only）**。
- **humextra の `HumdrumFile::findlcm` に int32
  中間オーバーフロー修正を当てる**: lcm 計算の途中式 `(a/GCD)*b` が int32
  で溢れて `Divisions error` になる曲が 5
  曲あった。`tools/patches/humextra-findlcm.patch` を `tools/build_humtools.sh`
  がビルド前に冪等適用する（適用済みソースでは何もしない）。
- 変換ツール（sic / shed / hum2xml / verovio）は **`tools/build_humtools.sh` が
  `vendor/` の中にビルドする**（システムへは入れない。cmake / make / g++
  が必要。 成果物は各サブモジュール内、ログは `vendor/.humtools-build.log`）。
  ビルドに失敗しても build.sh は止まらず、verovio 無しの環境では `.mxl` のみ
  生成して警告を出す。
- パスは
  `docs/{mxl,mid}/humdrum-polish-scores/<RISMシグルム>/<上流のbasename>.mid|.mxl`
  （上流のファイル名は 8,918
  件すべて一意でシグルム接頭辞を持つので、そのまま採用）。
- 索引のメタデータは各ファイルの参照レコードから取り出す:
  - `!!!COM` → composer（`Zieleński, Mikołaj` → `Mikołaj Zieleński` に整形）
  - `!!!CDT` → born / died（`~1550-~1615`、`1532/1533-1585/08/30`、
    `-1752/02/17` などの書式を各側の最初の 4 桁として読む）
  - `!!!GTL` + `!!!OTL` + `!!!OMV` → title（`作品名 (楽章番号). 楽章名`。 OTL
    が既に `II. Romance` のように番号で始まる場合は番号を重ねない）
  - `!!!PDT` → date、`!!!URL-scan` → source（原資料スキャンの URL。 `@EN{…}`
    の注釈は切り捨てる）
- **全 8,918 曲が `!!!CDT` を持つ**（うち 2,722 曲は空＝Anonim 等の無名作）。
  サイト共通の `filterCopyright`（没年 1925 以降は除外）がそのまま効き、 実測で
  **485 曲が索引から外れる**（Paderewski 1941 没 140 曲・ Walczyński 1937 没 106
  曲・Stojowski 1946 没 34 曲・Szymanowski 1937 没 31 曲・Różycki 1953 没 27
  曲・Joteyko 1932 没 26 曲 ほか。没年が無いが 生年だけ判明する 5
  曲も、没年を確認できないため保守的に除外）。 CDT
  が空の無名作品は生没年なし＝上流の宣言に従って残す。
- mxl は MusicXML 2.0。参考レコードは XML コメントとして全件保持され、さらに
  作曲者・題名・ライセンスを `<identification>` / `<work>` として注入してある
  （MuseScore で開けることを確認済み）。`*I""…`
  由来のパート名の先頭クォートは落とす。
- 冪等（生成済みはスキップ、`--force` で作り直し）。**音の出ない MIDI は残さず
  索引にも載せない**。失敗は `humdrum-failures-humdrum-polish-scores.log` に
  記録されビルドは止まらない。
- **mxl ↔ MIDI の突合検査**: 両方が揃った曲について MusicXML の実音ノート数と
  MIDI の note-on 数を比べ、`xml > midi × 1.6` かつ差が 100 音を超える曲は
  verovio が途中で切れているとみなす。いったん壊れトークン修復版で作り直して
  再検査し、なお駄目なら **.mid を削除して索引から載せない**（mxl は残す）。
  正常曲の実測は中央値 1.00・95% 点 1.03 で、リピート展開は MIDI 側が増える
  方向に効くので下限側は検査しない。生成済みのペアも再実行のたびに再検査される。
- **MIDI の時系列健全性検査**: sic 訂正が running status を崩す曲は、verovio も
  エラーを出さずに時系列の壊れた MIDI を作る（末尾に数時間〜数十時間の tail が
  付き、注釈の time が `347:37` になる・difficulty 0 で索引から落ちる）。
  「再生時間 30 分超 × 音密度 1.5 音/秒未満」で壊れとみなし、外交的版＋壊れ
  トークン修復のテキストで作り直す（実績 110 曲、`172 分 → 3.4 分` 等）。
  それでも直らなければ **.mid を削除して mxl-only にする**。修復不能は sowinski
  `Mazepa op.75` の 1 曲（sic 版は時系列がドリフトし、外交的版は verovio
  がセグフォルトする＝ソース構造そのものに起因）。
- **修復版レジストリ** `humdrum-rescued-humdrum-polish-scores.log`:
  フォールバックで 作った .mid / .mxl
  を「ファイル名・対象・段階・理由（変換エラーの要約）」で
  曲ごとに記録する台帳（TSV）。「このファイルは修復版か?」を grep
  で即照合できる。
  冪等・累積（スキップした曲は前回の記録を引き継ぐ）なのでコミット対象。欠落を
  取り戻すには `--force` での全量再変換が必要。
- **`!!ignore` 注記は尊重する**: コーパスの 14 曲にはデータ部に `!!ignore` 行が
  あり、verovio はそこから先を変換しない（`!!Xignore` で解除。2019 年に verovio
  側で追加された仕組みで、未確定の領域を鳴らさないための注記）。 上流は MIDI
  を同梱していないので、上流の `bin/makeMidi` と同じ挙動になる。
  それらの曲の短い MIDI は設計どおりなので突合検査の対象外。mxl は hum2xml が
  コメントを無視するので全小節分入る。
- **`*>` セクション記号は verovio の癖として知られる**: `*>A` / `*>B` と展開表
  `*>[A.A]` があると verovio の ExpansionMap が解決に失敗して、MIDI が空
  （note-on 0）や途中で切れる（無音 MIDI 22 曲・途中で切れて突合検査に掛かる曲
  などで計 24 曲が該当）。フォールバックでセクション指定を平坦化して
  書き出しどおりの一巡再生に直し、直後にもう一度同じ検証を通す。
- **MIDI に失敗しても .mxl が在れば索引に残す**: `file` が `.mxl` で終わる
  mxl-only エントリとして vendor 索引に入れる。build.js は mid 樹では .mid
  のエントリだけ・mxl 樹では全件（.mid → .mxl への付け替え＋mxl-only）を拾う
  ので、注釈（time / difficulty 等）は付かないが**譜面としてはサイトに載る**。
  実績: 時系列修復の導入後、MIDI 失敗は sowinski `Mazepa op.75` の 1 曲のみ
  （mxl-only）。mxl は全 8,918 曲が生成され、索引は全 8,918 曲を網羅する。
- 手元だけ実行する場合:
  ```sh
  sh tools/build_humtools.sh                              # 初回のみ（ツールのビルド）
  deno run -A tools/build_humdrum_polish.ts --limit 10    # 動作確認
  deno run -A tools/build_humdrum_polish.ts --workers 3   # 全曲（nproc=4 で数時間）
  ```
- 作曲者名はコーパスの **441 名を `composer.tsv` に追加済み**（有名作曲者は
  日本語読み、それ以外は `名前<TAB>名前`）。未登録だと localize.js が `composer`
  を削除するので、名前を足したら行も足す。

### humdrum-chopin-first-editions（`vendor/humdrum-chopin-first-editions`）の取り込みについて

- コレクション id は
  **`humdrum-chopin-first-editions`**（`docs/{mxl,mid}/humdrum-chopin-first-editions/`、
  索引は `vendor/humdrum-chopin-first-editions.json`）。配布元
  https://github.com/pl-wnifc/humdrum-chopin-first-editions は、Chopin
  Institute（NIFC）が 公開する**ショパン作品の初版スコアの転写**（Web フロントは
  chopinscores.org、 LICENSE.txt は
  **CC-BY-4.0**、`Copyright 2017-2021 The Fryderyk Chopin Institute`）。 CC-BY
  なので**帰属表示が必須** — LICENSE.txt は「先頭 5
  行を認めよ」と定めているので、 `docs/collections.json` の maintainer / web /
  license、mxl 内の `<rights>`
  （`Copyright 2017-2021 The Fryderyk Chopin Institute / CC-BY-4.0`
  を全件注入）、 この README で明示する。
- 対象は **512 曲**（`.mxl` 512・`.mid` 512、欠落も mxl-only も 0）。上流は
  `kern/` が リポジトリ直下のフラット構造（polish の `<siglum>/kern/`
  と違い、ファイル名 `007-1-KI-001.krn` が版の
  ID）。全曲がショパン作で、`!!!COM` は `F. Chopin` /
  `Fryderyk Chopipn`（typo）等 **11 種類の表記ゆれ**があり
  `Chopin, Fryderyk`（表示 `Fryderyk Chopin`）に正規化する。
- 変換は polish と**同じツール・同じ工程**
  （`tools/build_humdrum_polish.ts --collection humdrum-chopin-first-editions`）。
  上流の Makefile は `hum2mid` 経由の MIDI 生成だが、本ビルドは polish と同じ
  sic → shed → verovio → hum2xml に揃え、4 段階フォールバック・findlcm パッチ・
  MIDI 時系列健全性検査・mxl↔MIDI 突合検査をそのまま共有する（polish 節参照）。
  実績: **失敗 0**（mxl は壊れトークン修復 36 曲・外交的版＋修復 1 曲で救済、
  mid は壊れトークン修復 5 曲・時系列修復 1 曲で救済）。
- 源に `!!!CDT` / `!!!YEC` / `!!!YEM` / `!!!URL-scan`
  が無いのでコレクション設定から補う:
  - **生没年は全件 1810-1849** を代入（`build.js` の著作権ゲート（没年 1925
    以降は除外）
    を確実に通すため両側一組で代入する。片側だけの代入はしないポリシー）。
    結果として 512 曲すべて索引に載る。
  - **mxl の `<rights>`** に Copyright と CC-BY-4.0 を注入。
  - **source** はデータの後に続く末尾参照ブロック（Humdrum 仕様）にある
    `!!!rism-permalink`（RISM の版記録）を採用 — 364 曲。polish
    は既存索引の内容を
    変えないよう先頭ブロックのみ読む現行仕様のまま（`tailRefs` 設定で切替）。
- 題名は `!!!PTL`（親題）+ `!!!OTL` + `!!!OPS` → `作品群. 楽曲名 (Op. n)` （例
  `Cinq Mazurkas. Mazourka No. 1. (Op. 6)`）。タイトルページ由来の改行記号 `|`
  （123 曲）と PTL 末尾の `.` が結合で重なった `..`（27 曲）は畳む。題名が無い 5
  曲は `!!!AGN`（楽曲種別。全 512 曲に付く）で代える。
- mxl は polish と同じ MusicXML 2.0。参照レコードは `<!-- INFO key=... -->`
  コメントとして 全件保持（末尾ブロックの rism
  連も含む）、作曲者・題名・ライセンスを `<identification>` / `<work>` /
  `<movement-title>` として注入。
- 冪等（生成済みはスキップ、`--force` で作り直し）。**音の出ない MIDI
  は残さず索引にも 載せない**。失敗は
  `humdrum-failures-humdrum-chopin-first-editions.log` に記録され
  ビルドは止まらない（実績 0 件＝ログ自体が無い）。フォールバックで作った .mid /
  .mxl は
  `humdrum-rescued-humdrum-chopin-first-editions.log`（修復版レジストリ・TSV）に
  曲ごと・理由付きで記録される（polish 節参照。実績は mxl 37 曲・mid 6 曲）。
- 手元だけ実行する場合:
  ```sh
  sh tools/build_humtools.sh                                          # 初回のみ
  deno run -A tools/build_humdrum_polish.ts --collection humdrum-chopin-first-editions --limit 10
  deno run -A tools/build_humdrum_polish.ts --collection humdrum-chopin-first-editions --workers 3
  ```
- 作曲者名は 1 名（`Fryderyk Chopin`）で `composer.tsv` 登録済み。

### PublicDomainSongAnthology（Public Domain Song Anthology）の取り込みについて

- コレクション id は
  **`PublicDomainSongAnthology`**（`docs/{mxl,mid}/PublicDomainSongAnthology/`、
  索引は
  `vendor/PublicDomainSongAnthology.json`）。配布元はバージニア大学の研究データ
  リポジトリ Dataverse、
  https://dataverse.lib.virginia.edu/dataset.xhtml?persistentId=doi:10.18130/V3/C4RD06
  （**DOI: 10.18130/V3/C4RD06**）。中身は David Berger / Chuck Israels
  編の歌曲集 _The Public Domain Song Anthology: With Modern and Traditional
  Harmonization_ （Aperio Press、書籍本体は doi:10.32881/book2）を 1
  曲ずつ配布したもの。
- **ライセンスは CC0-1.0**（Dataverse
  のメタデータに明記＝`license.rightsIdentifier`）。 原歌曲はすべて US
  でパブリックドメイン、この版に付いた現代のハーモナイズも著作者が CC0
  で放棄している。
- **vendor/ に置くのは zip だけ**（submodule
  ではない）。https://doi.org/10.18130/V3/C4RD06 から
  `doi-10.18130-v3-c4rd06.zip`（約 49MB）を取得して `vendor/` に置く
  （`.gitignore` 済み＝リポジトリには含めない）。`--zip <path>` /
  `PDSA_ZIP=<path>` でも指定できる。zip が無い場合は警告してビルドは続く。
- zip は 3 系統（PDF 349 / Sibelius `.sib` 351 / MusicXML `.xml` 348）と紹介 PDF
  を 含むが、**採用するのは MusicXML 348 曲だけ**。PDF はこのサイトの配布形式
  （MIDI / MusicXML）に合わず、`.sib` は Sibelius 専用形式だから。
- **mxl は MusicXML 本体を無改変で再パック**する（`mimetype`
  を非圧縮で先頭に置き、 `META-INF/container.xml` を付けるだけ＝Sibelius 19.5
  直出しの MusicXML 3.0）。 さらに `<identification>` に `<rights>`（CC0
  の権利表記）と `<source>` （配布元 DOI）を注入する。`YELLOW ROSE OF TEXAS`
  だけ上流が `Copyright ©` という 壊れた `<rights>`
  を持つので除去して置き換える。
- **mid は docs/mxl の実物 .mxl から MuseScore で生成**する（OpenScore
  系と同じ工程）。 音の出ない MIDI は残さず索引にも載せない。mscore
  が無い環境では `.mxl` だけで 索引は作られる。
- パスは `docs/{mxl,mid}/PublicDomainSongAnthology/<上流の basename>.mxl|.mid`。
  上流のファイル名は **ALL CAPS で記号が `_` に置換**されたまま採用する （例
  `AFTER YOU_VE GONE.mxl` ＝ 原題 "AFTER YOU'VE GONE"。上流 PDF 側は元の記号の
  ままなので対応は取れる）。曲名はファイル名ではなく索引の `title` （MusicXML の
  `work-title`、改行は空白に畳む）で読む。
- **creator は「作曲者/作詞者」の複合表記が大多数**（`Donaldson/Kahn` ＝ 作曲
  Walter Donaldson・作詞 Gus
  Kahn、`Wm. Steffe/Julia Ward Howe`、`Layton/Creamer` など）。
  `tools/build_pdsa.ts` の `CREDITS` 表で **composer / lyricist / arranger
  に分離**する。 `Spiritual` / `American Folk Song` / `English Nursery Rhyme`
  などの無名系 （`Traditional/W.C. Handy`
  のように整理者だけ指定されている曲を含む）は composer を
  `Traditional`（composer.tsv 登録済み ＝「民謡」）に寄せ、人名が残る場合は
  lyricist / arranger に渡す。表に無い表記は「"/" の前＝作曲者・後ろ＝作詞者」の
  既定規則に任せる。
- 同一の creator 表記でも曲によって作曲者が違うことがある（`Von Tilzer` は Harry
  と Albert の兄弟で、このコーパスには両方の曲がある）。そういう曲だけ
  `PER_FILE` で 上流ファイル名単位の指定にしている（該当 6 曲）。
- **生没年は確認できる作曲者だけ**入れる（サイト共通の方針）。`build.js` の
  `filterCopyright`（没年 1925 以降は除外）がそのまま効くので、Irving Berlin
  （1989 没）・Eubie Blake（1983 没）・W. C. Handy（1958 没）・Gershwin（1937
  没）・ Jerome Kern（1945 没）などの曲は索引から外れる（ファイルは `docs/`
  に残す ＝ lilypond-songs / OpenScore Orchestra
  と同じ扱い）。生没年の無い作曲者 （大半は姓だけの表記）は上流の CC0
  宣言に従って索引に残る。 実測: **348 曲中 139 曲に生没年**があり、そのうち
  **83 曲が没年 1926 以降で 索引から外れる**。表示されるのは **265 曲**（.mid /
  .mxl とも全 348 曲が `docs/` にあるのは変わらない）。
- **mscore が拒否した曲は救済する**: `CAROL OF THE BELLS` だけ
  `<time-modification>` が `actual 2 : normal 1`（実在しないタプレット）で
  MuseScore 4.7 が import に失敗する （exit=40）。配布する `.mxl`
  は**無改変のまま**、MIDI 生成だけその 2 要素を外した 一時 mxl
  で再試行する（音価は `<duration>` で与えられているので再生時間は変わらない。
  実測 51 秒・275 音）。救済できた行は
  `pdsa-rescued.log`（TSV・累積・コミット対象）に
  「ファイル・対象・段階・理由」で記録する。救済も駄目なら .mid を残さず
  mxl-only に する（実績 0 曲）。
- 作曲者名は `composer.tsv` に **181
  名を追加**してある（有名作曲者は日本語読み、 それ以外は
  `名前<TAB>名前`）。未登録だと localize.js が `composer` を消す。
- 手元だけ実行する場合:
  ```sh
  deno run -A tools/build_pdsa.ts --no-midi --limit 10   # mxl と索引だけ（動作確認）
  deno run -A tools/build_pdsa.ts --workers 3            # 全曲（348 曲・mscore で 1〜2 時間）
  ```

### gregobasecorpus（GregoBaseCorpus）の取り込みについて

- コレクション id は **`gregobasecorpus`**（`docs/{mxl,mid}/gregobasecorpus/`、
  索引は `vendor/gregobasecorpus.json`）。配布元は GregoBase（グレゴリオ聖歌の
  オープンデータベース）の Corpus プロジェクト、
  https://github.com/bacor/gregobasecorpus （メンテナ Bas Cornelissen）。 中身は
  GregoBase から収録・校訂した **gabc 形式の chant 9,130 曲**（v0.4）。
- **ライセンスは CC0-1.0**（各 gabc ファイルの `gabc-copyright` ヘッダと
  リポジトリ宣言の両方に明記）。GregoBase 自体の譜面はすべてパブリックドメイン。
- **vendor/ に置くのは zip だけ**（submodule ではない）。
  https://github.com/bacor/gregobasecorpus/releases の v0.4 zip
  （`gregobasecorpus-v0.4.zip`、約 32MB）を取得して `vendor/` に置く
  （`.gitignore` 済み＝リポジトリには含めない）。`--zip <path>` /
  `GREGOBASE_ZIP=<path>` でも指定できる。zip が無い場合は警告してビルドは続く。
- **MusicXML と MIDI は自前の gabc パーサで直接書き出す**（`tools/gabc.ts` ＝
  `tools/build_gregobase.ts` から利用）。gabc → MusicXML → MIDI という MuseScore
  経由の変換はせず、パーサが同一の音符列から **MusicXML（`chantToMusicXml`）と
  SMF バイナリ（`chantToSmf`）を両方**生成する。 そのため mscore は不要で、全
  9,130 曲が同一エンジンで処理される。
- パーサの仕様は **gregorio 本家（v6）の lexer 実装に準拠**している
  （`gabc-notes-determination.l` を参照）。要点:
  - 字母 `a`〜`n`・`p`（`o` は oriscus 記号）＝譜表位置、大文字は punctum
    inclinatum。クリスムは `[cf]b?[1-5]`、4 線譜の線位置は
    `linePos() = 6 + 2*(line-1)`、c クリスム＝線上 C4・f クリスム＝線上 F3。
    モードと終止音の対応（1/2→D3・3/4→E3・5/6→F3・7/8→G3）がコーパス統計と一致。
  - フラットは位置ごとに持ち、ナチュラルまで有効。`cb`/`fb` クリスムは
    初期キーに1フラット（B の位置）。
  - 音価は「四分音符＝プンクトゥム、`.` モラ＝2 倍」だけを採用。`vv`/`vvv`
    （ビビルガ/トリビルガ）と `ss`/`sss` は gregorio の dump と同じく
    **同音高の音符を 2/3 個**として展開する。エピセーマ・クイルスマ・
    リクエスチェンティアなどの字形記号は音価に影響しないので読み飛ばす。
  - **検証**: `--verify` で全曲を `gregorio -F dump` と突合する（音高列・
    区切り線列を 4 ワーカーで比較）。最新の実行では **ok=8946 / 音高不一致 3 /
    区切り不一致 0**。音高不一致の 3 曲は `$...$` TeX 構文を gregorio 自身が
    読み間違えるケース（ギローム括弧 `$\guillemotright$` を含む 01155・01215、
    ダガー `$\dag$` を含む 08752。gabc として正しい側＝当方を採用）。 gregorio
    側の構文エラーで突合不能なのは 181 曲（`m1` 未定義マクロ・
    エンコード異常など。当方のパーサは警告付きで生成を続ける）。
- **MusicXML の拍子は `senza-misura`（自由拍）**: 聖歌には拍子概念がなく、 gabc
  の区切り線（`,` `;` `:` `::`）は拍線ではなく句読点。**数値拍子
  （`<time><beats>…`）を入れると verovio がクラッシュする**（最小 2 小節の
  テストでも SIGFPE。verovio 6.4.0-dev 実測）ので、全曲 `<senza-misura/>`。
  小節は divisio maior（`:`）と finalis（`::`）ごとに区切り、譜表は
  `<staff-lines>4</staff-lines>`。verovio / MuseScore 4.7 の両方が 4 線譜を
  正しく扱い、MuseScore でインポートしても直接生成した SMF と同一の MIDI に
  なることを確認済み。区切り線の対応は minima＝`dotted`・minor＝`regular`・
  major＝`light-light`・finalis＝`light-heavy`（verovio は `light` 非対応）。
- MIDI は 120 BPM・Choir Aahs（program 52）・480 tpq の SMF。
- パスは `docs/{mxl,mid}/gregobasecorpus/NNNNN.mid|.mxl`（NNNNN＝gabc の
  `_gregobase_id` を 5 桁にゼロ埋め）。索引の `title` は gabc の `name`、
  `source` は `_gregobase_url`（作品ページへのリンク）。**作曲者は持たない**
  （GregoBase に作曲者情報が無いため `collections.json` にも `composer`
  を書かない。 無くても索引のエントリは消えず、`build.js` は composer
  を補うだけで、 `localize.js` も無いフィールドを触らない）。
- **除外した 7 曲**（`gregobasecorpus-failures.log` に記録）: 本体が空の 6
  曲（08025・04191・08490・09171・07685・08249）と、 ノート列の中に `|`
  が入った多声 1 曲（08265）。索引は 9,123 曲。
- 手元だけ実行する場合:
  ```sh
  deno run -A tools/build_gregobase.ts --limit 10   # 動作確認
  deno run -A tools/build_gregobase.ts              # 全曲（gregorio 不要・数分）
  deno run -A tools/build_gregobase.ts --verify     # gregorio と全曲突合
  ```

## 必要環境

- **deno** …
  メインツール一式（`tools/*.ts`・`build.js`・`annotation.js`・`localize.js`）
- **python3** … ABC 系 mxl 生成（`tools/build_mxl.py`、python-ly 依存）と
  mutopia の `.ly` 書き換え（`tools/convert-ly-compat.py`＝LilyPond 同梱の
  `convert-ly` 実行）
- **cmake / make / g++** … humdrum 系コーパス（polish-scores /
  chopin-first-editions）用ツール（sic・shed・hum2xml・verovio）を `vendor/`
  内にビルドするとき（`tools/build_humtools.sh`。無い場合は該当ツールだけ
  使えない＝`.mid` が生成されず警告で継続）
- **LilyPond 2.24** … ABC 系 mxl 生成（`tools/build_mxl.py`）と **mutopia の
  `.mid` 生成に必須**（`lilypond` が PATH に必要。 `apt install lilypond`
  等。`LC_ALL=C` で実行するためログ判定が安定）
- **MuseScore（mscore）** … OpenScore Lieder / StringQuartets と OpenScore
  Orchestra の `.mid` 生成に必須:

  | 導入方法                                         | 手順                                                                                                                                                                                                                                                                                   |
  | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | AppImage（推奨・リポジトリには**含められない**） | https://musescore.org/download から公式 AppImage を取得し `tools/*.AppImage` に配置（`.gitignore` 済み）。FUSE 無し環境では初回に自動展開して実行し、展開済みの AppRun（`vendor/.mxl-tmp/mscore/`）を以後は優先して使う（`--version` 探索は環境によって揺れるので 3 回まで再試行する） |
  | パッケージマネージャ                             | `apt install musescore` / `snap install musescore` 等                                                                                                                                                                                                                                  |
  | 手元のパス                                       | `MSCORE=/path/to/mscore sh build.sh`                                                                                                                                                                                                                                                   |

  mscore が無い場合は**警告のみでビルドは継続**する（該当 `.mid` は生成されず、
  StringQuartets は mxl のみ・Lieder は一部 mxl のみ・OpenScore Orchestra も mxl
  のみの リストになる。mxl 自体は影響なし）。

## 成果物の採用方針

- mxl 採用: ABC 系（`music-abc` / `tunebook-abc` / `ABC_TuneBooks`）＋ OpenScore
  系（`Lieder` / `StringQuartets` / `OpenScoreOrchestra`、MuseScore
  出力で高忠実度。 `OpenScoreOrchestra` のみ**注釈（主旋律指定、ライセンスが本体
  CC0 と異なる CC-By-SA）を 抜いた** mxl を配布する）
- LilyPond 系 `mutopia` / `lilypond-songs` は **midi のみ採用（mxl 不採用）** —
  `ly-to-musicxml` 出力が楽譜アプリの品質基準を満たさないため（詳細は
  `MXL-STATUS.md`）
- humdrum 系（`humdrum-polish-scores` / `humdrum-chopin-first-editions`）は
  **mxl ＋ midi を採用**（変換ツールは `vendor/` 内にビルド）
- `PublicDomainSongAnthology` は**上流の MusicXML をそのまま mxl に**して **midi
  を MuseScore で生成**（変換を経ないため忠実度は上流そのもの）
