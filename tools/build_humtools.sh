#!/bin/sh
# humdrum 系コーパス（humdrum-polish-scores / humdrum-chopin-first-editions）の
# 変換に必要な外部ツールを vendor/ の中だけにビルドする
#（システムへのインストールはしない）。
#
#   humlib   https://github.com/craigsapp/humlib    → bin/sic, bin/shed
#   humextra https://github.com/craigsapp/humextra  → bin/hum2xml（MusicXML 化）
#   verovio  https://github.com/rism-digital/verovio → build/verovio（MIDI 化）
#
# 3 つとも git submodule（vendor/{humlib,humextra,verovio}）。
# ビルド成果物は各サブモジュールの中（gitignore 済みでコミットされない）。
#
# ビルドに失敗してもこのスクリプトは exit 0（build.sh を止めない）。
# verovio が無い環境では tools/build_humdrum_polish.ts が .mid を飛ばして
# .mxl のみ生成し、警告を出す。
set -u

cd "$(dirname "$0")/.."
jobs="${HUMTOOLS_JOBS:-4}"
log="vendor/.humtools-build.log"
: >"$log"

warn() { echo "build_humtools: WARNING: $*" >&2; }

# --- humlib: sic（sic 訂正の適用）/ shed（spine の整形、上流 makeMidi と同じ） ---
if [ ! -x vendor/humlib/bin/sic ] || [ ! -x vendor/humlib/bin/shed ]; then
  echo "build_humtools: humlib をビルド (sic, shed) → $log"
  if make -C vendor/humlib -j"$jobs" library >>"$log" 2>&1 &&
    make -C vendor/humlib sic shed >>"$log" 2>&1; then
    :
  else
    warn "humlib のビルドに失敗（vendor/humlib が未初期化? git submodule update --init）→ $log"
  fi
fi

# --- humextra: hum2xml（Humdrum **kern → MusicXML） ---
# findlcm の int32 中間オーバーフロー修正（Divisions error 対策）を
# ビルド前に冪等適用する。適用済みソースなら何もしない。
if [ -f vendor/humextra/src/HumdrumFile.cpp ] &&
   ! grep -q 'sheetmusic-db patch: tools/patches/humextra-findlcm.patch' vendor/humextra/src/HumdrumFile.cpp; then
  echo "build_humtools: humextra に findlcm パッチを適用 → tools/patches/humextra-findlcm.patch"
  if patch -p1 -d vendor/humextra -N -s < tools/patches/humextra-findlcm.patch >>"$log" 2>&1 &&
     grep -q 'sheetmusic-db patch: tools/patches/humextra-findlcm.patch' vendor/humextra/src/HumdrumFile.cpp; then
    # パッチ後のソースで作り直すため既存バイナリを捨てる
    rm -f vendor/humextra/bin/hum2xml
  else
    warn "findlcm パッチの適用に失敗 → $log"
  fi
fi
if [ ! -x vendor/humextra/bin/hum2xml ]; then
  echo "build_humtools: humextra をビルド (hum2xml) → $log"
  if make -C vendor/humextra -j"$jobs" library >>"$log" 2>&1 &&
    make -C vendor/humextra hum2xml >>"$log" 2>&1; then
    :
  else
    warn "humextra のビルドに失敗（vendor/humextra が未初期化?）→ $log"
  fi
fi

# --- verovio: .krn → .mid（上流の makeMidi と同じ変換器） ---
if [ ! -x vendor/verovio/build/verovio ]; then
  echo "build_humtools: verovio をビルド (cmake) → $log"
  if cmake -S vendor/verovio/cmake -B vendor/verovio/build -DCMAKE_BUILD_TYPE=Release >>"$log" 2>&1 &&
    cmake --build vendor/verovio/build --target verovio -j"$jobs" >>"$log" 2>&1; then
    :
  else
    warn "verovio のビルドに失敗（.mid は生成されません）→ $log"
  fi
fi

exit 0
