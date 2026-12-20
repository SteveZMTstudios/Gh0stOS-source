#!/usr/bin/env python3
"""Mirror the published Gh0st OS apt repository into a static tree.

Upstream builds its packages in GitHub Actions and publishes them to
https://therezor.github.io/CardPuterZeroOS/apt with a signed Release file.
This script copies the signed index files and the pool files they reference,
so the mirror keeps upstream's signatures and can be served from any web host.

Usage: mirror.py [OUTDIR]   (default: site/apt)
"""

import email.utils
import hashlib
import os
import re
import shutil
import sys
import time
import urllib.request
from pathlib import Path

BASE = os.environ.get(
    "GH0ST_APT_ORIGIN", "https://therezor.github.io/CardPuterZeroOS/apt"
).rstrip("/")
SUITES = ("stable", "edge")
UA = "Gh0stOS-source-mirror/1.0"


def fetch(url, retries=4):
    """Return (bytes, mtime or None) from url."""
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": UA, "Accept-Encoding": "identity"}
            )
            with urllib.request.urlopen(req, timeout=120) as r:
                data = r.read()
                mtime = None
                lm = r.headers.get("Last-Modified")
                if lm:
                    try:
                        mtime = email.utils.parsedate_to_datetime(lm).timestamp()
                    except (TypeError, ValueError):
                        mtime = None
                return data, mtime
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"fetch failed: {url}: {last}")


def parse_sha256(text):
    out = []
    in_sha = False
    for line in text.splitlines():
        if line.startswith("SHA256:"):
            in_sha = True
            continue
        if in_sha:
            if line.startswith(" ") and line.strip():
                parts = line.split()
                if len(parts) == 3:
                    out.append((parts[2], parts[0], int(parts[1])))
            elif line.strip():
                in_sha = False
    return out


def parse_packages(text):
    out = []
    for block in text.split("\n\n"):
        fn = re.search(r"^Filename: (.+)$", block, re.M)
        sz = re.search(r"^Size: (\d+)$", block, re.M)
        if fn and sz:
            out.append((fn.group(1).strip(), int(sz.group(1))))
    return out


def write(path, data, mtime=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".part")
    tmp.write_bytes(data)
    tmp.replace(path)
    if mtime:
        os.utime(path, (mtime, mtime))


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "site/apt")
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    wanted = {}
    for suite in SUITES:
        ddir = f"dists/{suite}"
        inrel, mt = fetch(f"{BASE}/{ddir}/InRelease")
        write(out / ddir / "InRelease", inrel, mt)
        cleartext = inrel.split(b"-----BEGIN PGP SIGNATURE-----")[0].decode(
            "utf-8", "replace"
        )
        entries = parse_sha256(cleartext)
        if not entries:
            raise RuntimeError(f"{suite}: no SHA256 entries in InRelease")
        for rel, sha, size in entries:
            data, mt = fetch(f"{BASE}/{ddir}/{rel}")
            if len(data) != size or hashlib.sha256(data).hexdigest() != sha:
                raise RuntimeError(f"{suite}: hash/size mismatch for {rel}")
            write(out / ddir / rel, data, mt)
            # Acquire-By-Hash: yes: apt may fetch this path instead.
            if rel.startswith("main/binary-arm64/"):
                write(
                    out / ddir / "main/binary-arm64/by-hash/SHA256" / sha, data, mt
                )
            if rel.endswith("/Packages"):
                for fn, _ in parse_packages(data.decode("utf-8", "replace")):
                    wanted[fn] = None
        for name in ("Release", "Release.gpg"):
            try:
                data, mt = fetch(f"{BASE}/{ddir}/{name}")
                write(out / ddir / name, data, mt)
            except Exception as e:  # noqa: BLE001
                print(f"skip {suite}/{name}: {e}")

    for fn in sorted(wanted):
        data, mt = fetch(f"{BASE}/{fn}")
        write(out / fn, data, mt)

    total = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    print(
        f"mirrored {len(wanted)} pool files, {total / 1048576:.1f} MiB into {out}"
    )


if __name__ == "__main__":
    main()
