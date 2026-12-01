# Navette 设计

<!-- 2026-12-01 起草；数据源在同一天用真实数据核实过（§3） -->

## 1. 做什么

用户存几条常走的路线，Navette 按公开的时刻表和实时数据回答：

- **今天、明天几点出门**：从「要赶的那班车」或「几点要到」往回推，算出每一段坐哪一班、换乘赶不赶得上。
- **出了什么事**：路线上的晚点、取消、中断、罢工计划；只管路线上的线路和今天会走的时段。
- **赶不上时怎么办**：下一个能接上的组合；关键一段停运时，用户事先确认过的备选路线。

谁来提醒、什么时候说话由调用方决定：命令行只回答问题；Cirra 的「通勤」插件（cirra-plugins `plugins/commute`）定时问 Navette，再按自己的规矩说出来（§6）。

## 2. 路线

```jsonc
{
  "name": "to-work",
  "days": ["mon","tue","wed","thu","fri"],   // 可能去的日子；具体哪天去由「去公司的日子」决定（§2.2）
  "depart_at": "08:05",                      // 或 "arrive_by"，或在某一段写 prefer_departures
  "min_transfer_minutes": 4,
  "legs": [
    { "choose": [                             // 二选一段：坐车或走路，看哪个能赶上下一段
      { "network": "lignes-azur", "lines": ["L1"], "from": "…", "to": "…" },
      { "walk_minutes": 9 }
    ] },
    { "network": "zou-trains", "from": "…", "to": "…", "prefer_departures": ["08:12","08:42"] },
    { "network": "envibus", "lines": ["1"], "from": "…", "towards": "…" }
  ],
  "fallbacks": ["to-work-by-bus"]             // 关键一段停运时换成哪条路线（用户确认后才存）
}
```

- 站名用 GTFS 里的名字，存的时候解析成 stop_id 一起存（站名会改，比如机场旁边的火车站数据里还叫旧名）。
- 一段可以写好几条线（比如 `["L1","L4"]`）：哪辆先来坐哪辆。
- `prefer_departures`：用户习惯坐的几班。提醒时把这几班都报出来，让用户自己挑。
- 季节性路线（滑雪大巴）：加 `months`。

### 2.1 偶尔去的地方

不存成路线，存成「常去的地方」（一个站或一个区域）。问「明天下午去 X 怎么走」时，用已知的网络现算几种组合。第一版只在已存路线用到的网络里找，不做通用的路径规划。

### 2.2 去公司的日子

上班路线不是每个工作日都走（有远程的日子）。三种来源，按顺序：

1. 用户当场说了（「明天在家」「这周二、四去公司」）：只管说的那几天。
2. `office_days: "ask-weekly"`：每周第一个工作日的前一晚问一次「这周哪几天去公司？」，没回答就按「都可能去」处理，提醒照发但措辞轻一点。
3. 以后可以读日历（有「远程」「WFH」的日子不提醒）。

## 3. 数据源（2026-12-01 实测）

都在 [transport.data.gouv.fr](https://transport.data.gouv.fr)，免费、不用 key。清单在 `networks/fr-paca.json`。

| 网络 | 时刻表 | 实时 | 实测 |
|---|---|---|---|
| Lignes d'Azur（尼斯电车、公交） | GTFS 9.9 MB，有效到 2027-02 | 车次更新、车辆位置；**没有异常公告** | 实时数据正常，900 多个车次 |
| ZOU! 火车（TER Sud） | GTFS 5.2 MB | 车次更新、异常公告 | 正常；异常公告 35 条（比如「后面几节车厢不载客」） |
| SNCF 全国 | GTFS（大），opendatasoft 上 | 车次更新（只有接下来 60 分钟）、异常公告 | 异常公告 358 条，有多种语言 |
| ZOU! Express、ZOU! Proximité（大区大巴） | GTFS | 车次更新、异常公告 | 没实测 |
| Envibus（Sophia、Antibes 一带） | GTFS，**一段一段发，最近一段到 2026-12-20** | **没有** | 发布方的服务器从云端连不上；transport.data.gouv.fr 的备份（resource-history）能下 |
| Palm Bus（Cannes） | GTFS 11 MB | 车次更新、车辆位置、异常公告 | 没实测 |
| Compagnie des Autobus de Monaco | GTFS 1 MB | 没有 | 没实测 |

数据里要注意的：

- **站名用旧名**：ZOU! 火车数据里机场旁边的火车站叫「Nice Saint-Augustin」。搜站时把别名、旧名都算上，在 `networks/*.json` 里写别名表。
- **同一个站在不同网络里名字不一样**：火车数据里是普通写法（`Xxx-sur-Mer`），大巴数据里是全大写加前缀（`GARE SNCF XXX SUR MER`）。换乘按坐标对，不按名字。
- **时刻表会过期**：每个网络读 `feed_info` 或 `calendar` 的结束日期；离过期不到 7 天就提醒（数据会过期，不是路线没车了）。
- **地址会变**：`networks/*.json` 里的地址只是提示，每周用 transport.data.gouv.fr 的 API（`/api/datasets`）重新取一次。原地址下不了就用它的 resource-history 备份。
- **实时数据没了**：退回时刻表，回答里标明「按时刻表」，不假装是实时的。
- **火车的晚点和异常公告是两份**，要分别读，再按车次号对起来。

## 4. 结构

```
src/
  types.ts          Network、Route、Leg、Departure、Disruption
  networks.ts       读 networks/*.json；用 transport.data.gouv.fr 的 API 刷新地址
  gtfs/static.ts    下载 GTFS zip，流式读，只留路线用到的线和站，存成小 JSON（node）
  gtfs/rt.ts        读 GTFS-RT protobuf（纯 JS）
  stops.ts          搜站：名字、别名、坐标
  plan.ts           纯函数：按出发时间、换乘时间、二选一段算出一串车，判断赶不赶得上
  alerts.ts         哪些异常和路线有关；同一件事的 id 和状态，给调用方去重
  config.ts         读 ~/.navette/config.json
bin/navette.mjs     命令行
networks/           各地区的网络清单
```

**GTFS 不整个放进内存**：全国 SNCF 那份很大。每周按 `ETag` / `Last-Modified` 下载一次，没变就不下；流式读一遍，只留路线用到的线和站，存进缓存目录（`~/.navette/cache/`，Cirra 插件里是 `cirra.data.path()`）。加了新路线再筛一遍。

**查实时数据的频率由调用方定**：Navette 只提供「现在查一次」。建议只在出门前那段时间查（出发前 30 分钟到最后一段下车）。

## 5. 命令行

```
navette next [路线]            接下来几班，整条路线怎么接（实时有就用）
navette plan [路线] [--tomorrow] 明天几点出门；每一段坐哪班
navette status [路线]          现在有什么异常；明天有没有罢工计划
navette stops <网络> <名字>     搜站（加路线时用）
navette feeds                  各个网络的数据状态：最后更新、过期日、实时通不通
```

输出两种：给人看的文字、`--json` 给程序用（Cirra 插件、以后云上的提醒）。

## 6. 谁来提醒（Cirra 插件那边）

Cirra 的「通勤」插件只依赖 Navette 的发布包，自己管：

| 时候 | 说什么 |
|---|---|
| 前一天晚上（默认 19:30） | 明天要走的路线有没有问题：罢工计划、施工、改线。SNCF 一般在前一天 17 点公布罢工日的运行计划。没事不说 |
| 出门前（默认提前 20 分钟） | 这几班的实时情况；常坐的几班都报，赶不上换乘就直接说下一个组合 |
| 下班前（回程路线，默认提前 15 分钟） | 同上，回程方向 |
| 随时 | 今天要走的路线出了事才说；同一件事只说一次，恢复了说一句 |

详细的在 cirra-plugins 的 `docs/commute.md`。

## 7. 分几步做

| 步 | 做什么 |
|---|---|
| 0.1（做了大部分，2026-12-01） | `gtfs/static`、`gtfs/rt`、`plan`、`config`；命令行 `next`、`plan`、`stops`、`feeds`；先接 Lignes d'Azur、ZOU! 火车、Envibus |
| 0.2（做了，2026-12-01） | `alerts` 和 `status`；SNCF 全国的实时数据和公告（按车次号对 ZOU! 火车；全国时刻表本身没接，太大，也用不上）；公告里的日期；公告说取消的车不算进路线；时刻表过期提醒；发第一个包 v0.2.0。Cirra 插件接上放到插件那边做 |
| 0.3 | 巴黎（IDFM PRIM，要 key）；Palm Bus、ZOU! 大巴、摩纳哥 |
| 以后 | 开车一段（TomTom）；滑雪季路线；读日历判断远程的日子 |

测试：`plan`、`alerts` 用纯函数测；GTFS 用编的小 zip；GTFS-RT 用录下来的真数据（公开数据，可以进仓库，但不录用户路线上的特定车次作为「用户路线」的例子）。

## 8. 异常公告怎么认（0.2，用真实数据定的）

- **SNCF 全国的公告**：`informed_entity` 里是行程 id，比如 `OCESN878981F`，中间是车次号；和 ZOU! 时刻表的 `trip_short_name`（车次号）对。文字最多 8 种语言，取法语。
- **ZOU! 的公告**：`route_id` 是 `SNC:FR:Route::…`，在任何时刻表文件里都找不到，只能靠文字：写了车次号的（「TER 17410」）按车次号认；都没有的，文字里提到路线上的站名就算（「Obstacle sur la voie à Nice Saint Augustin」）。站名太短（少于 6 个字母，比如「Nice」）不算，免得太多误报。
- **公告的有效期常常是「发布期」，不是事情发生的那几天**：比如周末的施工，周二就开始发。所以再读文字里写的日期；有日期就按日期判断是不是这天的事。不在这天、但在之后一周、并且是路线会走的日子的，放进「之后几天」。
- **公告说某班车取消**（effect NO_SERVICE，或文字里有 supprimé、annulé、ne circule pas）：点名的车次不超过 3 班时，算路线时当成取消；点名太多的通常是一段线路的施工通知，交给实时数据判断。
- 同一条公告常常同时出现在 ZOU! 和 SNCF 两份数据里，按标题和开始时间去重。
