#!/bin/sh
# LilyPond compat wrapper used via `ly-to-musicxml --lilypond-bin`.
#
# ly-to-musicxml generates a temporary wrapper score declaring
# `\version "2.26.0"` and compiles it with the real LilyPond.  The installed
# LilyPond is older (2.24.3), so rewrite that declaration in the last
# argument (always the wrapper score) before handing over.
#
# Extra include paths:
#   - vendor/lilypond-songs: resolves `\include "util.ly"` there
#   - tools/ly-stubs: empty stubs for `paper13/16/20/26.ly` (mutopia)
set -eu

SELF_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO=$(CDPATH= cd -- "$SELF_DIR/.." && pwd)
REAL=${LILYPOND_REAL:-/usr/bin/lilypond}

last=
for arg do
  last=$arg
done
case $last in
  *.ly)
    sed -i 's/\\version "2\.26\.0"/\\version "2.24.3"/' "$last"
    ;;
esac

exec "$REAL" \
  -I "$REPO/vendor/lilypond-songs" \
  -I "$REPO/vendor/lilypond-songs/ly" \
  -I "$SELF_DIR/ly-stubs" \
  "$@"
