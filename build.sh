#!/bin/sh
set -eu

# 1. OpenScore (Lieder / StringQuartets):
#    a) generate missing .mid from .mscx/.mscz with MuseScore (mscore — required,
#       see README.md; skipped with a warning when unavailable), then
#    b) copy .mid/.mxl into docs/{mid,mxl}/<coll> preserving relative paths.
#       .mxl archives get the spec-required leading `mimetype` entry added when
#       missing (upstream MuseScore exports lack it).
#    Note: StringQuartets ships no MIDI upstream — it depends on step a).
deno run -A tools/generate_openscore_midi.ts
deno run -A tools/copy_openscore.ts

# 1c. Refresh the score-index json (regenerated from the current vendor state,
#     so newly generated MIDI files are picked up as .mid entries).
deno run -A vendor/extract_openscore.ts ./vendor/Lieder vendor/Lieder.json
deno run -A vendor/extract_openscore.ts ./vendor/StringQuartets vendor/StringQuartets.json

# 1d. Mutopia: .ly -> .mid with LilyPond (lilypond は PATH 上に必要。
#     README.md 参照。無ければエラーで止まるので、無い環境では手でコメントアウト)。
#     冪等（生成済みの .mid はスキップ）。失敗は mutopia-midi-failures.log に
#     記録され build は止まらない。準備（前処理ツリー + convert-ly）は
#     vendor/.mutopia-tmp/tree にキャッシュされ、--reprepare で作り直す。
deno run -A tools/generate_mutopia_midi.ts --workers "${MUTOPIA_WORKERS:-4}"

# 1e. Mutopia のスコア索引 json（.mid の有無を反映するため generate の後に呼ぶ）。
deno run -A tools/extract_mutopia.ts

# 1f. OpenScore Orchestra（配布元: https://github.com/markGotham/hauptstimme）:
#     注釈（赤 lyric = 主旋律の指定、ライセンスが本体と異なる）を除いた .mxl を
#     docs/mxl/OpenScoreOrchestra へ、その .mxl から MuseScore で .mid を
#     docs/mid/OpenScoreOrchestra へ。索引 vendor/OpenScoreOrchestra.json もここで
#     書き換える。冪等（生成済みはスキップ、--force で再生成）。mscore が無い環境では
#     .mxl だけ作られる。
deno run -A tools/build_openscore_orchestra.ts --workers "${OPENSCORE_ORCHESTRA_WORKERS:-3}"

# 1g. humdrum 系コーパス（いずれも NIFC / CC-BY-4.0、上流 makeMidi と同工程:
#     sic 訂正 → verovio で .mid、hum2xml で .mxl）:
#     - humdrum-polish-scores … ポーランドの図書館所蔵スコア 8,918 曲
#       https://github.com/pl-wnifc/humdrum-polish-scores
#     - humdrum-chopin-first-editions … ショパン作品の初版 512 曲
#       https://github.com/pl-wnifc/humdrum-chopin-first-editions
#     変換ツール（sic/shed/hum2xml/verovio）は vendor/ 内にビルドする
#     （tools/build_humtools.sh、システムへのインストールなし）。
#     冪等（生成済みはスキップ）。失敗は humdrum-failures-<collection>.log に
#     記録し、音の出ない .mid は索引に載せない。フォールバックで作った
#     .mid / .mxl は humdrum-rescued-<collection>.log（修復版レジストリ）に
#     曲ごと・理由付きで記録される。生没年は各ファイルの !!!CDT から
#     取り（chopin は源に CDT が無いため 1810-1849 を代入）、build.js の著作権
#     判定（1925）がそのまま効く。
sh tools/build_humtools.sh
deno run -A tools/build_humdrum_polish.ts --collection humdrum-polish-scores --workers "${HUMDRUM_WORKERS:-3}"
deno run -A tools/build_humdrum_polish.ts --collection humdrum-chopin-first-editions --workers "${HUMDRUM_WORKERS:-3}"

# 1h. Public Domain Song Anthology（UVA Dataverse、CC0 のパブリックドメイン
#     歌曲集 348 曲）: zip 内の MusicXML を mimetype 先頭の .mxl に再パックし、
#     その .mxl から MuseScore で .mid を docs/mid/PublicDomainSongAnthology へ。
#     配布 zip は vendor/doi-10.18130-v3-c4rd06.zip に手で置く（README.md 参照、
#     無い場合は警告して継続）。冪等（生成済みはスキップ、--force で再生成）。
#     mscore が無い環境では .mxl だけ作られる。
deno run -A tools/build_pdsa.ts --workers "${PDSA_WORKERS:-3}"

# 1i. GregoBaseCorpus（GregoBase の gabc 楽譜 9,130 曲、CC0）: 自前の gabc
#     パーサ（tools/gabc.ts）で MusicXML（senza-misura・4 線譜）と SMF を
#     直接書き出し、docs/{mxl,mid}/gregobasecorpus/ と索引
#     vendor/gregobasecorpus.json を作る。gregorio / mscore は不要。
#     配布 zip は vendor/gregobasecorpus-v0.4.zip に手で置く（README.md 参照、
#     無い場合は警告して継続）。冪等（生成済みはスキップ、--force で再生成）。
#     音の出ない .mid は索引に載せない。検証は
#     `deno run -A tools/build_gregobase.ts --verify`（gregorio と全曲突合）。
deno run -A tools/build_gregobase.ts

# 2. MusicXML (.mxl) for ABC-sourced works only (idempotent; failures are
#    logged to mxl-failures.log and do not abort the build).
#    LilyPond-sourced collections (mutopia, lilypond-songs) are MIDI-only:
#    ly-to-musicxml output fails the sheet-music quality bar — beams are
#    dropped entirely and most works get overfilled measures / skipped voices
#    (lilypond-songs included). See MXL-STATUS.md "最終決定 (2026-10-10)".
#    To re-attempt after a higher-fidelity converter exists, add the collection
#    ids back to --collections below (all code remains in place).
python3 tools/build_mxl.py --collections music-abc,tunebook-abc,ABC_TuneBooks --workers "${MXL_WORKERS:-4}"

# 3. JSON trees: docs/mid/json (MIDI entries) and docs/mxl/json (MusicXML
#    entries, restricted to works whose .mxl was built or copied above).
deno run -A build.js

# 4. MIDI-derived annotations (time/difficulty/bpm/instruments), mirrored to
#    the mxl tree.
deno run -A annotation.js

# 5. Localise composer names into en/ja for both trees.
deno run -A localize.js
