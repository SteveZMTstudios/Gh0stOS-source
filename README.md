# Gh0stOS-source

Read-only mirror of the Gh0st OS apt repository for `stevezmt.top`:

- Upstream: <https://therezor.github.io/CardPuterZeroOS/apt>
- Mirror: <https://stevezmt.top/Gh0stOS-source/apt>

`mirror.py` copies the signed `InRelease`/`Release` files, the `Packages`
indexes (plus their `by-hash` copies) and every `pool/` file those indexes
reference, for the `stable` and `edge` suites. GitHub Actions runs it daily
and deploys the result to GitHub Pages.

No package is rebuilt or re-signed: the files are byte-for-byte from upstream,
so the Gh0st archive keyring on the device verifies them unchanged.

## Device configuration

`/etc/apt/sources.list.d/gh0st.sources`:

```
Types: deb
URIs: https://stevezmt.top/Gh0stOS-source/apt
Suites: stable
Components: main
Signed-By: /usr/share/keyrings/gh0st-archive-keyring.pgp
```

`/etc/apt/sources.list.d/gh0st-edge.sources`:

```
Types: deb
URIs: https://stevezmt.top/Gh0stOS-source/apt
Suites: edge
Components: main
Signed-By: /usr/share/keyrings/gh0st-archive-keyring.pgp
```

Do not put this mirror under the Debian source or chsrc: it only holds the
Gh0st OS packages.
