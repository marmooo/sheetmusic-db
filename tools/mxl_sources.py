#!/usr/bin/env python3
"""Resolve the source (LilyPond .ly file or ABC chunk) for every NNNN number
in a collection, using the vendor json files as the authoritative numbering.

The numbering (docs/<collection>/NNNN.mid) is produced by the vendor/*.js
scripts and stored in vendor/<collection>.json (or vendor/mutopia/list.json).
These functions turn each NNNN into the concrete source material needed to
build docs/mxl/<collection>/NNNN.mxl.
"""
import glob
import json
import os
import re
import zipfile
import xml.etree.ElementTree as ET

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _local(tag):
    return tag.split("}")[-1]


def _rdf_getval(root, name):
    for e in root.iter():
        if _local(e.tag) == name:
            return e.text
    return None


# --------------------------------------------------------------------------
# LilyPond collections
# --------------------------------------------------------------------------

def _load_mutopia_rdf_map():
    """mp:id -> {'lyFile':..., 'dir':..., 'ly_is_zip':...} for every RDF."""
    rdfs = sorted(glob.glob(os.path.join(REPO, "vendor/mutopia/data/**/*.rdf"),
                            recursive=True))
    m = {}
    for rf in rdfs:
        d = os.path.dirname(rf)
        try:
            root = ET.parse(rf).getroot()
        except ET.ParseError:
            continue
        mp_id = _rdf_getval(root, "id")
        ly = _rdf_getval(root, "lyFile")
        if mp_id is None:
            continue
        m[mp_id] = {
            "lyFile": ly,
            "dir": d,
            "ly_is_zip": bool(ly and ly.endswith(".zip")),
        }
    return m


def _load_lilypond_songs_ly_map():
    """NNNN -> ly path, from lilypond-songs.json.org (has the 'ly' field)."""
    with open(os.path.join(REPO, "vendor/lilypond-songs.json.org"),
              encoding="utf-8") as f:
        d = json.load(f)
    m = {}
    for item in d:
        num = int(item["file"].split("/")[-1].split(".")[0])
        m[num] = item["ly"]
    return m


def _pick_main_ly_from_zip(zip_path):
    """Choose the single main .ly inside a lyFile zip.

    Many zips define the music as variables in one file and put the actual
    ``\\score`` blocks in another (or none at all).  Prefer a file that
    actually contains a top-level ``\\score``/``\\book``; among those prefer
    ``score.ly``/``main.ly``, then non-part files, then the shallowest.
    Falls back to the shallowest non-part file if no file has a score.
    """
    score_re = re.compile(r"\\score\b|\\book\b")
    with zipfile.ZipFile(zip_path) as z:
        lys = [n for n in z.namelist()
               if n.endswith(".ly") and not n.startswith("__MACOSX")]
        if not lys:
            return None
        if len(lys) == 1:
            return lys[0]
        has_score = {}
        for n in lys:
            try:
                has_score[n] = bool(score_re.search(
                    z.read(n).decode("utf-8", "replace")))
            except KeyError:
                has_score[n] = False
    scored = [n for n in lys if has_score[n]]
    pool = scored if scored else lys

    def depth(n):
        return n.count("/")

    for n in pool:
        if os.path.basename(n) in ("score.ly", "main.ly"):
            return n
    parts = re.compile(r"-(cello|viola|violin|basso|mand[12]|flute|oboe|"
                       r"clarinet|trumpet|horn|trombone|soprano|alto|tenor|"
                       r"baritone|bass|voice|rec|lt|mt|ht|br|tpt|tbn)$",
                       re.IGNORECASE)
    nonpart = [n for n in pool if not parts.search(os.path.basename(n)[:-3])]
    cands = nonpart or pool
    cands.sort(key=lambda n: (depth(n), n))
    return cands[0]


def _read_zip_ly(zip_path, member):
    with zipfile.ZipFile(zip_path) as z:
        return z.read(member)


# --------------------------------------------------------------------------
# ABC collections
# --------------------------------------------------------------------------

def _read_abc_chunks(abc_path):
    """Split an ABC file into (preamble, {xid: chunk}) using the same rule as
    vendor/*.js: text.split(/^X:/m), keep chunks whose first line starts with
    digits. The preamble is everything before the first '^X:' line."""
    with open(abc_path, encoding="utf-8", errors="replace") as f:
        text = f.read()
    m = re.search(r"(?m)^X:", text)
    preamble = text[:m.start()] if m else ""
    parts = re.split(r"(?m)^X:", text)
    chunks = {}
    for part in parts:
        dm = re.match(r"([0-9]+)", part)
        if dm:
            chunks[int(dm.group(1))] = part
    return preamble, chunks


# --------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------

def build_manifest(collection):
    """Return {NNNN(int): source_spec} for a collection.

    source_spec kinds:
      {'kind':'ly', 'path': <ly path>, 'zip': None|<zip path>, 'member': None|<member>}
      {'kind':'abc', 'path': <abc path>, 'xid': <int>, 'preamble': <str>}
    """
    manifest = {}
    if collection == "mutopia":
        rdf_map = _load_mutopia_rdf_map()
        with open(os.path.join(REPO, "vendor/mutopia/list.json"),
                  encoding="utf-8") as f:
            db = json.load(f)
        # track per-work conversion key so duplicate ids share one work
        for item in db:
            num = int(item["file"].split("/")[-1].split(".")[0])
            mp_id = item["id"]
            info = rdf_map.get(mp_id)
            if not info or not info["lyFile"]:
                manifest[num] = {"kind": "missing", "reason": f"no lyFile for {mp_id}"}
                continue
            ly_rel = info["lyFile"]
            base = info["dir"]
            if info["ly_is_zip"]:
                zp = os.path.join(base, ly_rel)
                if not os.path.exists(zp):
                    manifest[num] = {"kind": "missing", "reason": f"zip missing {zp}"}
                    continue
                member = _pick_main_ly_from_zip(zp)
                if not member:
                    manifest[num] = {"kind": "missing", "reason": f"no ly in {zp}"}
                    continue
                manifest[num] = {"kind": "ly", "path": None, "zip": zp,
                                 "member": member, "work": mp_id}
            else:
                lp = os.path.join(base, ly_rel)
                if not os.path.exists(lp):
                    manifest[num] = {"kind": "missing", "reason": f"ly missing {lp}"}
                    continue
                manifest[num] = {"kind": "ly", "path": lp, "zip": None,
                                 "member": None, "work": mp_id}
    elif collection == "lilypond-songs":
        ly_map = _load_lilypond_songs_ly_map()
        with open(os.path.join(REPO, "vendor/lilypond-songs.json"),
                  encoding="utf-8") as f:
            db = json.load(f)
        for item in db:
            num = int(item["file"].split("/")[-1].split(".")[0])
            ly_rel = ly_map.get(num)
            if not ly_rel:
                manifest[num] = {"kind": "missing", "reason": f"no ly for {num}"}
                continue
            lp = os.path.join(REPO, "vendor", ly_rel)
            if not os.path.exists(lp):
                manifest[num] = {"kind": "missing", "reason": f"ly missing {lp}"}
                continue
            manifest[num] = {"kind": "ly", "path": lp, "zip": None,
                             "member": None, "work": str(num)}
    else:  # ABC collections
        with open(os.path.join(REPO, f"vendor/{collection}.json"),
                  encoding="utf-8") as f:
            db = json.load(f)
        # group by abc file
        by_file = {}
        for item in db:
            num = int(item["file"].split("/")[-1].split(".")[0])
            abc_name = item["id"].split("/", 1)[1].split(":X:")[0]
            xid = int(item["id"].split(":X:")[1])
            by_file.setdefault(abc_name, []).append((num, xid))
        for abc_name, entries in by_file.items():
            abc_path = os.path.join(REPO, "vendor", collection, abc_name)
            if not os.path.exists(abc_path):
                for num, xid in entries:
                    manifest[num] = {"kind": "missing", "reason": f"abc missing {abc_path}"}
                continue
            preamble, chunks = _read_abc_chunks(abc_path)
            for num, xid in entries:
                if xid not in chunks:
                    manifest[num] = {"kind": "missing", "reason": f"X:{xid} not in {abc_name}"}
                    continue
                manifest[num] = {"kind": "abc", "path": abc_path, "xid": xid,
                                 "preamble": preamble, "chunk": chunks[xid],
                                 "work": f"{abc_name}:{xid}"}
    return manifest


if __name__ == "__main__":
    for col in ["mutopia", "lilypond-songs", "music-abc", "tunebook-abc",
                "ABC_TuneBooks"]:
        man = build_manifest(col)
        missing = {n: s for n, s in man.items() if s["kind"] == "missing"}
        kinds = {}
        for s in man.values():
            kinds[s["kind"]] = kinds.get(s["kind"], 0) + 1
        print(f"{col}: {len(man)} entries {kinds} missing={len(missing)}")
        for n, s in list(missing.items())[:5]:
            print(f"   {n:04d}: {s['reason']}")
