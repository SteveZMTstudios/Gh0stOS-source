# Gh0stOS-source

A read-only mirror of the Gh0st OS apt repository, served at `stevezmt.top`. Package files and indexes keep their upstream signatures; nothing is repackaged or re-signed.

- Source Project: <https://github.com/therezor/CardPuterZeroOS>
- Upstream apt: <https://therezor.github.io/CardPuterZeroOS/apt>
- Mirror directory: <https://stevezmt.top/Gh0stOS-source/> [浙ICP备2025213066号](https://beian.miit.gov.cn/)
- Mirror apt: <https://stevezmt.top/Gh0stOS-source/apt/>
- Sync status: <https://stevezmt.top/Gh0stOS-source/sync-status.json>

## Device configuration

In `/etc/apt/sources.list.d/gh0st.sources`, change `URIs` to:

```text
Types: deb
URIs: https://stevezmt.top/Gh0stOS-source/apt
Suites: stable
Components: main
Signed-By: /usr/share/keyrings/gh0st-archive-keyring.pgp
```

In `/etc/apt/sources.list.d/gh0st-edge.sources`, change `URIs` to the same address and keep `Suites: edge`. After the change, run:

```bash
sudo apt-get update
apt-cache policy gh0st
```

The `origin` in the policy output should be `stevezmt.top` with priority `990`. This mirror does not distribute `gh0st-archive-keyring.pgp`; devices keep using the upstream-issued public key to verify `InRelease` and `Release`.

## Sync

The mirror is synchronized passively: GitHub Actions defines no scheduled job. Run the `mirror` workflow manually when an update is needed:

```bash
gh workflow run mirror.yml --repo SteveZMTstudios/Gh0stOS-source
```

You can also run `mirror` from the Actions page of the GitHub repository, or send a `repository_dispatch` event of type `mirror`.

Each sync updates `sync-status.json`, recording the last sync time, the `Date` and `Valid-Until` of `stable` and `edge`, the SHA-256 of the `Packages` indexes, the file count, the total byte count, and the upstream public key fingerprint. The file is formatted JSON that humans can read directly and scripts can parse.

The mirror contains the upstream apt indexes, `pool/` packages, and `.nojekyll`, and retains the `pool/` and `by-hash` files mirrored in the previous run. The directory listing page occupies `index.html`, so the upstream minimal `index.html` is replaced by the listing page; `gh0st-archive-keyring.pgp` is not distributed by this mirror.

## Verification

Check the sync record:

```bash
curl -fsSL https://stevezmt.top/Gh0stOS-source/sync-status.json
```

Compare the SHA-256 of the index files with upstream:

```bash
curl -fsSL https://stevezmt.top/Gh0stOS-source/apt/dists/stable/InRelease | sha256sum
curl -fsSL https://therezor.github.io/CardPuterZeroOS/apt/dists/stable/InRelease | sha256sum
```

The directory pages list the files in the mirror:

- <https://stevezmt.top/Gh0stOS-source/>
- <https://stevezmt.top/Gh0stOS-source/apt/>


