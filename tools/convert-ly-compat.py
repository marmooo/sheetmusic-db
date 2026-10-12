#!/usr/bin/env python3
"""convert-ly wrapper: fix Python 3.12 'bad escape' crash in convertrules re.sub.

LilyPond 2.24.3's convertrules.py contains replacement templates with
invalid letter escapes (e.g. '\\2 \\line {') which Python < 3.12 kept
literally but 3.12+ rejects.  Hook re._parser.parse_template (used by both
re.sub and Match.expand) to retry with those escapes escaped.
"""
import re, sys
from re import _parser as _re_parser

_orig_parse_template = _re_parser.parse_template

def parse_template_compat(source, pattern):
    try:
        return _orig_parse_template(source, pattern)
    except re.error:
        escaped = re.sub(r'\\([A-Za-z])', r'\\\\\1', source)
        return _orig_parse_template(escaped, pattern)

_re_parser.parse_template = parse_template_compat

target = sys.argv[1]
sys.argv = sys.argv[1:]
with open(target, 'rb') as f:
    src = f.read()
exec(compile(src, target, 'exec'), {'__name__': '__main__', '__file__': target})
