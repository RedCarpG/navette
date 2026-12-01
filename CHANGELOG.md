# 更新记录

## 0.4.0（2026-12-01）

- **DayPack**：一条路线一天的车次（从时刻表切出来的，不带实时）加上站名、实时数据的地址、时刻表到哪天，纯 JSON。`buildDayPack()`（Node，读时刻表）做出来，`planDay(pack, live)`（不依赖 Node）算出和 `planFor()` 一样的结果。电脑把 pack 传到别处（比如 Cloudflare Worker），那边不碰时刻表文件也能按实时数据和公告算。`trimPack()` 只留常坐班次前后几小时，传起来小。`planFor()` 现在就是 `buildDayPack` + `fetchLive` + `planDay`。
- **remind**（从 Cirra 通勤插件挪过来）：什么时候提醒、说什么（前一晚、出门前、路上、去公司的日子），中文。`remindTick()` 一分钟调一次，回这一刻要说的话和「说过了」；电脑上的插件和云上的值班用同一份，说法一样、不会重复说。
- `applyRealtime()` 的时刻表索引参数可以不给（车次号已经在每班车上）。

## 0.3.2（2026-12-01）

- 仓库改名为 `RedCarpG/navette-commute-planner`（npm 包名和命令还是 `navette`）：链接、GitHub Pages 地址（https://redcarpg.github.io/navette-commute-planner/）、查地址时的 User-Agent 跟着改。

## 0.3.1（2026-12-01）

- 找路线时，同名但不在一处的站（各地都叫「Gare」的）也会让你说清楚是哪个，不再随便挑一个。

## 0.3.0（2026-12-01）

- **找路线**：`navette trip <从哪> <到哪> [--date …] [--after HH:MM | --arrive HH:MM]`，给几种走法（直达、换乘，换乘时 400 米内能走过去）。几个网络的时刻表合起来查，按那天的日历（周末、节假日的车）。算法是 Connection Scan（`src/router.ts`，不依赖 Node）。
- **地点**：存的地方（配置的 `places`）、站名、「纬度,经度」、地址（OpenStreetMap 的 Nominatim 查，只发地址这几个字）。名字对上好几个离得远的站时列出来让你挑。
- **临时行程**：`--save 名字 [--pick 2]` 把一种走法存成只在那天用的路线（`date` 字段），和日常路线一样能 `plan`、`status`，有实时、公告。
- 整个时刻表第一次要建一个查路线用的缓存（几秒），之后一次查询一两秒。

## 0.2.2（2026-12-01）

- 每班车带 `mode`（电车、地铁、火车、公交、大巴、船、缆车），从 GTFS 的 `route_type` 来（基本和扩展的都认）；火车线路的替代大巴算公交。命令行每段前面写上是什么车。时刻表索引的缓存换了一版，第一次会重建。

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
