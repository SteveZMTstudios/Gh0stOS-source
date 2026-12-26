# Gh0stOS-source

Gh0st OS apt 仓库的只读镜像，供 `stevezmt.top` 访问。包文件与索引保持上游签名，不重新打包或重新签名。

- Source Project: <https://github.com/therezor/CardPuterZeroOS>
- 上游 apt：<https://therezor.github.io/CardPuterZeroOS/apt>
- 镜像目录：<https://stevezmt.top/Gh0stOS-source/>
- 镜像 apt：<https://stevezmt.top/Gh0stOS-source/apt/>
- 同步状态：<https://stevezmt.top/Gh0stOS-source/sync-status.json>

## 设备配置

在 `/etc/apt/sources.list.d/gh0st.sources` 中，将 `URIs` 改为：

```text
Types: deb
URIs: https://stevezmt.top/Gh0stOS-source/apt
Suites: stable
Components: main
Signed-By: /usr/share/keyrings/gh0st-archive-keyring.pgp
```

在 `/etc/apt/sources.list.d/gh0st-edge.sources` 中，将 `URIs` 改为同一地址，并保留 `Suites: edge`。修改完成后执行：

```bash
sudo apt-get update
apt-cache policy gh0st
```

策略输出中的 `origin` 应为 `stevezmt.top`，优先级为 `990`。`gh0st-archive-keyring.pgp` 不由本镜像分发；设备继续使用上游签发的公钥验证 `InRelease` 与 `Release`。

## 同步

镜像采用被动同步：GitHub Actions 不设定时任务。请在需要更新时手动运行 `mirror` workflow：

```bash
gh workflow run mirror.yml --repo SteveZMTstudios/Gh0stOS-source
```

也可以在 GitHub 仓库的 Actions 页面运行 `mirror`，或发送类型为 `mirror` 的 `repository_dispatch` 事件。

每次同步更新 `sync-status.json`，记录上次同步时间、`stable` 与 `edge` 的 `Date`、`Valid-Until`、`Packages` 索引 SHA-256、文件数、总字节数和上游公钥指纹。该文件为格式化 JSON，人类可直接阅读，脚本也可解析。

镜像包含上游 apt 的索引、`pool/` 包和 `.nojekyll`，并保留上一轮已镜像的 `pool/` 与 `by-hash` 文件。目录枚举页占用 `index.html`，因此上游简版 `index.html` 由枚举页替代；`gh0st-archive-keyring.pgp` 不由本镜像分发。

## 验证

查看同步记录：

```bash
curl -fsSL https://stevezmt.top/Gh0stOS-source/sync-status.json
```

比较索引文件的 SHA-256 与上游是否一致：

```bash
curl -fsSL https://stevezmt.top/Gh0stOS-source/apt/dists/stable/InRelease | sha256sum
curl -fsSL https://therezor.github.io/CardPuterZeroOS/apt/dists/stable/InRelease | sha256sum
```

目录页列出镜像中的文件：

- <https://stevezmt.top/Gh0stOS-source/>
- <https://stevezmt.top/Gh0stOS-source/apt/>

[浙ICP备2025213066号](https://beian.miit.gov.cn/)
