# 更新记录

## 0.2.1（2026-12-01）

- 给嵌进别的程序用（Cirra 插件）：`planFor` 能传 `registry`（打包以后读不到 `networks/` 文件夹）；时刻表索引在内存里留 6 小时，每几分钟算一次也不用重读；`findStops()` 按名字搜站。

## 0.2.0（2026-12-01）

- 异常公告：按车次号（行程 id 里的或文字里写的「TER 17410」）、线路、站、文字里提到路线上的站来认；SNCF 全国的实时数据和公告也拿来对 ZOU! 火车（按车次号）。
- 公告文字里写的日期（「5-6 décembre」「du 26 novembre au 4 décembre」「13/12」）会被读出来：不在这天的放进「之后几天」，路线不走的日子（比如周末）不提。
- 公告说某班车取消（supprimé、annulé、ne circule pas）的，算路线时跳过这班。
- 标题太笼统（「Plus d'information :」）时用正文当标题。每条异常带 `key`，内容变了 key 就变，调用方用它判断「说过没有」。
- `navette status [路线] [--tomorrow]`：这天的异常、取消的车、之后几天的施工和罢工预告。
- 时刻表快过期、已经过期时提醒（Envibus 的时刻表是一段一段发的）。
- 计划里的提醒改成结构化的（`PlanWarning`、`FeedWarning`），命令行用中文说。
- `navette/core`：不依赖 Node 的部分（读实时数据、算路线、认公告），以后在 Cloudflare Worker 里用。

## 0.1.0（2026-12-01）

- 下载、缓存、筛选 GTFS 时刻表；读 GTFS-RT 实时数据；按常坐的班次往前往后推算整条路线；命令行 `plan`、`stops`、`feeds`。
