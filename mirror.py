#!/usr/bin/env python3
"""Mirror the published Gh0st OS apt repository into a static tree.

Upstream builds its packages in GitHub Actions and publishes them to
https://therezor.github.io/CardPuterZeroOS/apt with a signed Release file.
This script copies the signed index files and the pool files they reference,
so the mirror keeps upstream's signatures and can be served from any web host.

Usage: mirror.py [OUTDIR]   (default: site/apt)
"""

import datetime
import email.utils
import hashlib
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = os.environ.get(
    "GH0ST_APT_ORIGIN", "https://therezor.github.io/CardPuterZeroOS/apt"
).rstrip("/")
SUITES = ("stable", "edge")
UA = "Gh0stOS-source-mirror/1.0"
KEY_FILE = "gh0st-archive-keyring.pgp"
MIRROR_URL = os.environ.get(
    "MIRROR_URL", "https://stevezmt.top/Gh0stOS-source/apt"
).rstrip("/")
SOURCE_PROJECT = "https://github.com/therezor/CardPuterZeroOS"
PREV_STATE_URL = os.environ.get("PREV_STATE_URL", "").strip()
PREV_BASE = os.environ.get("PREV_BASE", "").strip().rstrip("/")


def fetch(url, retries=4, allow_404=False):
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
        except urllib.error.HTTPError as e:
            if allow_404 and e.code == 404:
                return None, None
            last = e
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"fetch failed: {url}: {last}")


def parse_release_fields(text):
    fields = {}
    for line in text.splitlines():
        if line.startswith("SHA256:"):
            break
        if ": " in line and not line.startswith(" "):
            key, value = line.split(": ", 1)
            fields[key] = value.strip()
    return fields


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


def now_utc():
    return datetime.datetime.now(datetime.timezone.utc)


def bool_env(name):
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes")


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "site/apt")
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    status_path = Path(
        os.environ.get("SYNC_STATUS_PATH", str(out / "sync-status.json"))
    )
    state_path = Path(
        os.environ.get("MIRROR_STATE_PATH", str(out / ".mirror-state.json"))
    )

    files = {}
    suite_info = {}
    wanted = {}

    for suite in SUITES:
        ddir = f"dists/{suite}"
        inrel, mt = fetch(f"{BASE}/{ddir}/InRelease")
        write(out / ddir / "InRelease", inrel, mt)
        files[f"{ddir}/InRelease"] = len(inrel)
        cleartext = inrel.split(b"-----BEGIN PGP SIGNATURE-----")[0].decode(
            "utf-8", "replace"
        )
        fields = parse_release_fields(cleartext)
        entries = parse_sha256(cleartext)
        if not entries:
            raise RuntimeError(f"{suite}: no SHA256 entries in InRelease")
        hashes = {}
        for rel, sha, size in entries:
            data, mt = fetch(f"{BASE}/{ddir}/{rel}")
            if len(data) != size or hashlib.sha256(data).hexdigest() != sha:
                raise RuntimeError(f"{suite}: hash/size mismatch for {rel}")
            write(out / ddir / rel, data, mt)
            files[f"{ddir}/{rel}"] = len(data)
            hashes[rel] = sha
            # Acquire-By-Hash: yes: apt may fetch this path instead.
            if rel.startswith("main/binary-arm64/"):
                bh = f"{ddir}/main/binary-arm64/by-hash/SHA256/{sha}"
                write(out / bh, data, mt)
                files[bh] = len(data)
            if rel.endswith("/Packages"):
                for fn, _ in parse_packages(data.decode("utf-8", "replace")):
                    wanted[fn] = None
        for name in ("Release", "Release.gpg"):
            try:
                data, mt = fetch(f"{BASE}/{ddir}/{name}")
                write(out / ddir / name, data, mt)
                files[f"{ddir}/{name}"] = len(data)
            except Exception as e:  # noqa: BLE001
                print(f"skip {suite}/{name}: {e}")
        suite_info[suite] = {
            "date": fields.get("Date"),
            "valid_until": fields.get("Valid-Until"),
            "packages_sha256": hashes.get("main/binary-arm64/Packages"),
            "packages_xz_sha256": hashes.get("main/binary-arm64/Packages.xz"),
        }

    for fn in sorted(wanted):
        data, mt = fetch(f"{BASE}/{fn}")
        write(out / fn, data, mt)
        files[fn] = len(data)

    # Other upstream apt files. The signing key stays upstream only.
    for name in (".nojekyll",):
        data, mt = fetch(f"{BASE}/{name}", allow_404=True)
        if data is not None:
            write(out / name, data, mt)
            files[name] = len(data)

    key_fingerprint = None
    upstream_index, _ = fetch(f"{BASE}/index.html", allow_404=True)
    if upstream_index:
        m = re.search(
            rb"fingerprint\s*<code>([0-9A-Fa-f ]+)</code>", upstream_index
        )
        if m:
            key_fingerprint = m.group(1).decode().replace(" ", "").upper()

    # Carry forward files mirrored earlier that upstream no longer lists:
    # previous by-hash indexes and older pool files, when still available
    # on the previous mirror.
    prev_state = None
    if PREV_STATE_URL and PREV_BASE:
        sep = "&" if "?" in PREV_STATE_URL else "?"
        try:
            raw, _ = fetch(
                f"{PREV_STATE_URL}{sep}v={int(time.time())}", allow_404=True
            )
            if raw:
                prev_state = json.loads(raw.decode("utf-8"))
        except Exception as e:  # noqa: BLE001
            print(f"previous state unavailable: {e}")
    if prev_state:
        for rel in prev_state.get("files", []):
            if not isinstance(rel, str) or rel in files or rel == KEY_FILE:
                continue
            parts = Path(rel).parts
            if not parts or rel.startswith("/") or ".." in parts:
                continue
            try:
                data, mt = fetch(f"{PREV_BASE}/{rel}", allow_404=True)
            except Exception as e:  # noqa: BLE001
                print(f"carry over failed {rel}: {e}")
                continue
            if data is None:
                continue
            write(out / rel, data, mt)
            files[rel] = len(data)

    total = sum(files.values())
    pool_files = sum(1 for k in files if k.startswith("pool/"))
    sync_at = now_utc()
    run_id = os.environ.get("GITHUB_RUN_ID", "")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    run_url = (
        f"https://github.com/{repo}/actions/runs/{run_id}"
        if repo and run_id
        else None
    )
    status = {
        "schema": 1,
        "last_sync": sync_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "last_sync_unix": int(sync_at.timestamp()),
        "source": BASE,
        "source_project": SOURCE_PROJECT,
        "mirror": MIRROR_URL,
        "run": run_url,
        "commit": os.environ.get("GITHUB_SHA") or None,
        "suites": suite_info,
        "key": {
            "fingerprint": key_fingerprint,
            "upstream_url": f"{BASE}/{KEY_FILE}",
        },
        "counts": {
            "files": len(files),
            "pool_files": pool_files,
            "total_bytes": total,
        },
        "excluded": [KEY_FILE],
        "replaced": ["index.html"],
    }
    status_path.parent.mkdir(parents=True, exist_ok=True)
    status_path.write_text(
        json.dumps(status, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(
        json.dumps(
            {"schema": 1, "last_sync": status["last_sync"], "files": sorted(files)},
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(
        f"mirrored {pool_files} pool files, {len(files)} files, "
        f"{total / 1048576:.1f} MiB into {out}"
    )


if __name__ == "__main__":
    main()
