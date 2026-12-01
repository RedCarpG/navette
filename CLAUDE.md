# Navette

查通勤的核心库和命令行。设计在 docs/design.md，先读它。

## 规矩

- **个人信息不进仓库**：用户的家、公司、站名、常坐的车次只放在本机 `~/.navette/config.json`。例子、测试、文档里一律用编的路线。推送前的钩子按本机 `.private-words` 查；新 checkout 先 `git config core.hooksPath .githooks`，不用 `--no-verify`。
- 这个仓库以后要能公开：别人的素材、key、token 都不进来。key 由调用方（命令行读环境变量，Cirra 插件用凭据管理器）传进来。
- 用户的路线和用核实结果记在私有仓库 RedCarpG/dev-assets 的 `navette/`。
- commit 信息用英文；文档、和用户说话用中文。
- 核心里实时数据那部分（读 GTFS-RT、算换乘、判断要不要说）不用 node 专有的东西，只用 `fetch` 和纯 JS，以后要能在 Cloudflare Worker 里跑；下载、解压大 GTFS 的部分可以用 node。
- 网络清单 `networks/*.json`：地址是提示，运行时以 transport.data.gouv.fr 的 API 为准；新加的网络写上核实日期。
- `site/` 是 GitHub Pages（介绍页 + 通勤卡演示，`.github/workflows/pages.yml` 发布）。`site/card/card.*` 是从 cirra-plugins 的 `plugins/commute/web/card.*` 复制来的，那边改了这里同步；演示数据（`demo-data.js`）全是编的，不放真实路线。
