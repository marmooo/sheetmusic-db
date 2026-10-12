#!/usr/bin/env python3
"""Build docs/mxl/<collection>/NNNN.mxl for every collection.

Aligned1:1 with the existing docs/mid/<collection>/NNNN.mid numbering (the
numbering is taken from the vendor json files, which is the same numbering the
vendor/*.js scripts used to write the .mid files).

LilyPond sources go through ly-to-musicxml (which shells out to LilyPond via
tools/lilypond-compat.sh); ABC sources go through croma. The resulting
score.musicxml is packed into an ODF-style .mxl zip (mimetype first, stored).

Duplicate Mutopia ids (one work split into several NNNN mids) are converted
once and the resulting mxl is copied to every number of that work.

Run:  python3 tools/build_mxl.py [--workers N] [--limit N] [--collections a,b]
"""
import argparse
import concurrent.futures
import os
import shutil
import subprocess
import sys
import time
import uuid
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mxl_sources import build_manifest, REPO

VENV_PY = os.path.join(REPO, ".venv", "bin", "python")
LY2MX = os.path.join(REPO, ".venv", "bin", "ly-to-musicxml")
CROMA = os.path.join(REPO, "vendor", "croma", "target", "release", "croma")
COMPAT = os.path.join(REPO, "tools", "lilypond-compat.sh")
CONVERT_LY = ["/usr/bin/python3", os.path.join(REPO, "tools", "convert-ly-compat.py"),
              "/usr/bin/convert-ly", "-e"]
OUT_ROOT = os.path.join(REPO, "docs", "mxl")
TMP_ROOT = os.path.join(REPO, "vendor", ".mxl-tmp")

MIMETYPE = b"application/vnd.recordare.musicxml"
CONTAINER = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<container>\n'
    '  <rootfiles>\n'
    '    <rootfile full-path="score.musicxml" '
    'media-type="application/vnd.recordare.musicxml+xml"/>\n'
    '  </rootfiles>\n'
    '</container>\n'
).encode("utf-8")


def log(msg):
    print(msg, flush=True)


# --------------------------------------------------------------------------
# preprocessing
# --------------------------------------------------------------------------

def _preprocess_ly_tree(root):
    """Apply cheap, safe fixes to every .ly/.ily under root.

    - strip UTF-8 BOM, normalise CRLF -> LF
    - merge `"..." + \\maintainer + "..."` tagline concatenations (LilyPond 2.24
      rejects string `+`; the maintainer name is irrelevant for MusicXML)
    - rewrite `~x` scheme format directives to `~a` (LilyPond 2.24's
      simple-format has no hex directive; lilypond-songs/util.ly uses it and
      crashes on en-dashes in composer strings)
    """
    import re
    # `"..." + \maintainer + "..."` (also \footer, \arranger, ...) string
    # concatenation; LilyPond 2.24 rejects string `+`, and the var value is
    # irrelevant for MusicXML, so merge the pieces into one string.
    tag_re = re.compile(r'"\s*\+\s*\\\w+\s*\+\s*"')
    # Old (pre-2.12) named context CREATOR `\context Staff = "top" << ... >>`;
    # LilyPond 2.24 treats bare `\context` as configure-only -> empty score, and
    # convert-ly leaves these unconverted, so rewrite them here. (The bare
    # `\context Type \var` form is left alone — retrying showed it does not
    # recover the empty-score failures and risks breaking config references.)
    ctx_re = re.compile(r'\\context\s+([A-Za-z]+)\s*=\s*"')
    changed = 0
    for dirpath, _dirs, files in os.walk(root):
        for fn in files:
            if not fn.endswith((".ly", ".ily", ".lyi")):
                continue
            p = os.path.join(dirpath, fn)
            try:
                with open(p, "rb") as f:
                    raw = f.read()
            except OSError:
                continue
            text = raw.decode("utf-8", errors="replace")
            orig = text
            if text.startswith("﻿"):
                text = text[1:]
            text = text.replace("\r\n", "\n").replace("\r", "\n")
            text = tag_re.sub(" ", text)
            text = ctx_re.sub(r'\\new \1 = "', text)
            if "consistsend" in text:
                text = text.replace("consistsend", "consists")
            if "~x" in text:
                text = text.replace("~x", "~a")
            if text != orig or raw != text.encode("utf-8"):
                with open(p, "w", encoding="utf-8", newline="\n") as f:
                    f.write(text)
                changed += 1
    return changed


def _uncomment_or_add_version(ly_path):
    """Make sure the main .ly has an active \\version so convert-ly runs.

    Returns the path (unchanged). Uncomment a commented version if present,
    otherwise prepend a conservative old version.
    """
    import re
    with open(ly_path, encoding="utf-8", errors="replace") as f:
        text = f.read()
    if re.search(r'(?m)^\s*\\version\s+"', text):
        return
    m = re.search(r'(?m)^(\s*)%\s*(\\version\s+"[^"]+")', text)
    if m:
        text = text[:m.start()] + m.group(1) + m.group(2) + text[m.end():]
    else:
        text = '\\version "2.12.0"\n' + text
    with open(ly_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def _inject_scheme_shims(workdir, main_ly):
    """Prepend no-op definitions for Scheme helpers removed from LilyPond 2.24.

    Old (<=2.17) mutopia files call ``override-auto-beam-setting``,
    ``revert-auto-beam-setting``, ``set-octavation``, ``ly:set-point-and-click``
    and reference a bare ``staff-space`` variable.  Modern LilyPond no longer
    defines these, so Guile aborts with ``Unbound variable`` and the whole file
    fails.  None of them change the pitches/rhythms that MusicXML captures
    (auto-beaming and layout spacing are visual only), so a no-op / default
    definition lets the file compile.  Only injected when the tree mentions one
    of them.
    """
    targets = ("override-auto-beam-setting", "revert-auto-beam-setting",
               "set-octavation", "ly:set-point-and-click", "staff-space")
    needed = False
    for dirpath, _d, files in os.walk(workdir):
        for fn in files:
            if not fn.endswith((".ly", ".ily", ".lyi")):
                continue
            try:
                with open(os.path.join(dirpath, fn), encoding="utf-8",
                          errors="replace") as f:
                    txt = f.read()
            except OSError:
                continue
            if any(t in txt for t in targets):
                needed = True
                break
        if needed:
            break
    if not needed:
        return
    shims = (
        '#(define (override-auto-beam-setting . args) #t)\n'
        '#(define (revert-auto-beam-setting . args) #t)\n'
        '#(define (set-octavation . args) #t)\n'
        '#(define (ly:set-point-and-click . args) #t)\n'
        '#(define staff-space 1.0)\n'
    )
    try:
        with open(main_ly, encoding="utf-8", errors="replace") as f:
            text = f.read()
    except OSError:
        return
    if "override-auto-beam-setting . args" in text:
        return  # already injected
    with open(main_ly, "w", encoding="utf-8", newline="\n") as f:
        f.write(shims + text)


def _rename_note_vars(root):
    """Rename top-level assignments to note-letter names (a-h), which LilyPond
    2.24 rejects. Best effort: `d = \\stemDown` -> `dstem = \\stemDown`, and
    every `\\d` reference -> `\\dstem`."""
    import re
    assign_re = re.compile(r'(?m)^([a-h])\s*=(\s*)')
    for dirpath, _dirs, files in os.walk(root):
        for fn in files:
            if not fn.endswith((".ly", ".ily", ".lyi")):
                continue
            p = os.path.join(dirpath, fn)
            with open(p, encoding="utf-8", errors="replace") as f:
                text = f.read()
            names = set(assign_re.findall(text))
            names = {n for n, _sp in names}
            if not names:
                continue
            for n in names:
                text = re.sub(r'(?m)^' + n + r'(\s*=)', n + r'stem\1', text)
                text = re.sub(r'\\' + n + r'(?![A-Za-z])', '\\' + n + 'stem', text)
            with open(p, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)


# --------------------------------------------------------------------------
# conversion
# --------------------------------------------------------------------------

def _materialize(workdir, spec):
    """Lay out the source in workdir. Returns the main .ly path (ly) or None."""
    if spec["kind"] == "ly":
        if spec.get("zip"):
            with zipfile.ZipFile(spec["zip"]) as z:
                z.extractall(workdir)
            main = os.path.join(workdir, spec["member"])
            return main
        else:
            if spec.get("collection") == "lilypond-songs":
                # Preserve the subdirectory so `../util.ly` includes resolve,
                # and drop a patched util.ly next to the song (and at the
                # workdir root) so it takes precedence over the -I repo copy.
                rel = spec["path"].split("lilypond-songs" + os.sep, 1)[-1]
                dst = os.path.join(workdir, rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(spec["path"], dst)
                util_src = os.path.join(REPO, "vendor", "lilypond-songs", "util.ly")
                if os.path.exists(util_src):
                    for put in (os.path.join(os.path.dirname(dst), "util.ly"),
                                os.path.join(workdir, "util.ly")):
                        os.makedirs(os.path.dirname(put), exist_ok=True)
                        shutil.copy2(util_src, put)
                return dst
            dst = os.path.join(workdir, os.path.basename(spec["path"]))
            shutil.copy2(spec["path"], dst)
            return dst
    return None


def _write_abc(workdir, spec):
    """Write a single-tune ABC file (preamble + one X: chunk). Returns path."""
    name = "tune.abc"
    p = os.path.join(workdir, name)
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(spec["preamble"])
        f.write("X:" + spec["chunk"])
    return p


def _convert_ly(workdir, main_ly, out_xml):
    """Direct ly-to-musicxml. Returns (ok, log)."""
    cmd = [VENV_PY, LY2MX, "--lilypond-bin", COMPAT, "-o", out_xml, main_ly]
    try:
        r = subprocess.run(cmd, cwd=workdir, capture_output=True, text=True,
                           timeout=600)
    except subprocess.TimeoutExpired:
        return False, "timeout"
    if r.returncode == 0 and os.path.exists(out_xml) and os.path.getsize(out_xml) > 0:
        return True, r.stderr[-2000:]
    return False, (r.stdout + r.stderr)[-3000:]


def _convert_ly_with_convertly(workdir, main_ly, out_xml):
    """Fallback: run convert-ly then ly-to-musicxml."""
    _prepare_convertly(workdir, main_ly)
    return _convert_ly(workdir, main_ly, out_xml)


def _prepare_convertly(workdir, main_ly):
    """Run convert-ly on the workdir's ly files and normalise the deprecated
    spanner commands convert-ly introduces."""
    _uncomment_or_add_version(main_ly)
    import re
    for dirpath, _d, files in os.walk(workdir):
        for fn in files:
            if fn.endswith((".ly", ".ily")):
                p = os.path.join(dirpath, fn)
                with open(p, encoding="utf-8", errors="replace") as f:
                    if not re.search(r'(?m)^\s*\\version\s+"', f.read()):
                        continue
                subprocess.run(CONVERT_LY + [p], capture_output=True, text=True,
                               timeout=120)
    # convert-ly renames old \\cresc/\\dim to \\deprecatedcresc etc., which are
    # music variables that cannot be attached with ^/_ in LilyPond 2.24.
    # Map them onto the modern spanner commands.
    dep_map = {
        "\\deprecatedcresc": "\\<",
        "\\deprecateddim": "\\>",
        "\\deprecatedendcresc": "\\!",
        "\\deprecatedenddim": "\\!",
    }
    for dirpath, _d, files in os.walk(workdir):
        for fn in files:
            if not fn.endswith((".ly", ".ily")):
                continue
            p = os.path.join(dirpath, fn)
            with open(p, encoding="utf-8", errors="replace") as f:
                text = f.read()
            if "\\deprecated" not in text:
                continue
            for a, b in dep_map.items():
                text = text.replace(a, b)
            with open(p, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)


def _convert_abc(workdir, abc_path, out_xml):
    cmd = [CROMA, "xml", "--recover", "-o", out_xml, abc_path]
    try:
        r = subprocess.run(cmd, cwd=workdir, capture_output=True, text=True,
                           timeout=300)
    except subprocess.TimeoutExpired:
        return False, "timeout"
    if r.returncode == 0 and os.path.exists(out_xml) and os.path.getsize(out_xml) > 0:
        return True, r.stderr[-1500:]
    # retry in strict mode (default) in case --recover changed semantics
    return False, (r.stdout + r.stderr)[-2000:]


def _write_mxl(score_xml, mxl_path):
    os.makedirs(os.path.dirname(mxl_path), exist_ok=True)
    tmp = mxl_path + ".part"
    with zipfile.ZipFile(tmp, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), MIMETYPE,
                   compress_type=zipfile.ZIP_STORED)
        z.writestr(zipfile.ZipInfo("META-INF/container.xml"), CONTAINER,
                   compress_type=zipfile.ZIP_DEFLATED)
        z.write(score_xml, "score.musicxml", compress_type=zipfile.ZIP_DEFLATED)
    os.replace(tmp, mxl_path)


# --------------------------------------------------------------------------
# task execution
# --------------------------------------------------------------------------

def _task(work_key, spec, numbers, out_dir, force):
    """Convert one unique work; copy the mxl to each member number."""
    if not force:
        pending = [n for n in numbers
                   if not os.path.exists(os.path.join(out_dir, f"{n:04d}.mxl"))]
        if not pending:
            return (work_key, "skip", len(numbers), "")
    workdir = os.path.join(TMP_ROOT, f"{os.getpid()}-{uuid.uuid4().hex[:8]}")
    os.makedirs(workdir, exist_ok=True)
    out_xml = os.path.join(workdir, "score.musicxml")
    try:
        if spec["kind"] == "ly":
            main_ly = _materialize(workdir, spec)
            _preprocess_ly_tree(workdir)
            _prepare_convertly(workdir, main_ly)
            _inject_scheme_shims(workdir, main_ly)
            ok, logtxt = _convert_ly(workdir, main_ly, out_xml)
            if not ok:
                # last-ditch: rename top-level note-letter assignments
                _rename_note_vars(workdir)
                ok, log2 = _convert_ly(workdir, main_ly, out_xml)
                logtxt = (logtxt + "\n---note-rename---\n" + log2)[-4000:]
        elif spec["kind"] == "abc":
            abc_path = _write_abc(workdir, spec)
            ok, logtxt = _convert_abc(workdir, abc_path, out_xml)
        else:
            return (work_key, "missing", len(numbers), spec.get("reason", ""))
        if not ok:
            return (work_key, "fail", len(numbers), logtxt)
        # fan out to every number
        os.makedirs(out_dir, exist_ok=True)
        for n in numbers:
            dst = os.path.join(out_dir, f"{n:04d}.mxl")
            if force or not os.path.exists(dst):
                _write_mxl(out_xml, dst)
        return (work_key, "ok", len(numbers), logtxt[-500:] if logtxt else "")
    except Exception as e:  # noqa
        return (work_key, "error", len(numbers), repr(e))
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def group_tasks(manifest):
    """Group manifest numbers by work key into conversion tasks."""
    groups = {}
    for num, spec in sorted(manifest.items()):
        key = spec.get("work", f"__single_{num}")
        groups.setdefault(key, {"spec": spec, "numbers": []})
        groups[key]["numbers"].append(num)
        # prefer a non-missing spec if one exists
        if groups[key]["spec"].get("kind") == "missing" and spec.get("kind") != "missing":
            groups[key]["spec"] = spec
    tasks = []
    for key, g in groups.items():
        tasks.append((key, g["spec"], g["numbers"]))
    return tasks


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--limit", type=int, default=0, help="only first N tasks")
    ap.add_argument("--collections", default="mutopia,lilypond-songs,music-abc,tunebook-abc,ABC_TuneBooks")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--status", action="store_true", help="just print progress")
    args = ap.parse_args()

    collections = [c.strip() for c in args.collections.split(",") if c.strip()]
    os.makedirs(TMP_ROOT, exist_ok=True)

    all_tasks = []
    for col in collections:
        man = build_manifest(col)
        for spec in man.values():
            spec["collection"] = col
        out_dir = os.path.join(OUT_ROOT, col)
        tasks = group_tasks(man)
        for key, spec, numbers in tasks:
            all_tasks.append((key, spec, numbers, out_dir))
    log(f"total unique works: {len(all_tasks)}")

    if args.status:
        done = 0
        todo = 0
        for _key, _spec, numbers, out_dir in all_tasks:
            if all(os.path.exists(os.path.join(out_dir, f"{n:04d}.mxl")) for n in numbers):
                done += 1
            else:
                todo += 1
        log(f"works done={done} todo={todo}")
        return

    if args.limit:
        all_tasks = all_tasks[:args.limit]

    counts = {"ok": 0, "skip": 0, "fail": 0, "error": 0, "missing": 0}
    files_ok = 0
    failures = []
    t0 = time.time()
    with concurrent.futures.ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(_task, k, s, n, d, args.force): k
                for (k, s, n, d) in all_tasks}
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            key, status, nfiles, logtxt = fut.result()
            counts[status] += 1
            if status == "ok":
                files_ok += nfiles
            elif status in ("fail", "error", "missing"):
                failures.append((key, status, logtxt))
            if i % 25 == 0 or i == len(all_tasks):
                el = time.time() - t0
                rate = i / el if el else 0
                eta = (len(all_tasks) - i) / rate if rate else 0
                log(f"[{i}/{len(all_tasks)}] {counts} files_ok={files_ok} "
                    f"{el:.0f}s eta={eta:.0f}s")

    log(f"done in {time.time()-t0:.0f}s: {counts} files_ok={files_ok}")
    if failures:
        fpath = os.path.join(REPO, "mxl-failures.log")
        with open(fpath, "w", encoding="utf-8") as f:
            for key, status, logtxt in failures:
                f.write(f"=== {key} [{status}]\n{logtxt}\n\n")
        log(f"{len(failures)} failures -> {fpath}")


if __name__ == "__main__":
    main()
