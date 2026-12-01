# Navette

查通勤：时刻表、实时晚点、罢工和异常，按你存好的路线算「几点出门、换乘赶不赶得上」。数据全部来自公开的交通开放数据（GTFS 时刻表、GTFS-RT 实时数据），不抓 App、不登录账号。

- 一个核心库 + 命令行：不依赖任何别的程序，自己就能用。
- [Cirra](https://github.com/RedCarpG/cirra-deskpet) 的「通勤」插件（cirra-plugins 的 `plugins/commute`）用它来提醒。
- 现在支持法国 PACA 大区（尼斯、Cannes、Antibes、Sophia、摩纳哥一带）的网络，见 [networks/fr-paca.json](networks/fr-paca.json)；以后加巴黎（IDFM PRIM）和别的城市。

> 介绍和能点的通勤卡演示：**https://redcarpg.github.io/navette-commute-planner/**

> 状态：0.3.0（2026-12-01）：命令行 `plan`、`status`、`trip`（临时找路线）、`stops`、`feeds`；异常公告、罢工和施工预告、时刻表过期提醒。更新记录见 [CHANGELOG.md](CHANGELOG.md)，设计见 [docs/design.md](docs/design.md)。

## 用法

```sh
npm install && npm run build
cp config.example.json ~/.navette/config.json   # 改成自己的路线
node bin/navette.mjs plan --tomorrow           # 明天每条路线怎么走
node bin/navette.mjs plan 路线名                 # 今天（带实时数据）
node bin/navette.mjs status --tomorrow         # 明天路线上的异常、取消的车，之后几天的施工和罢工预告
node bin/navette.mjs stops lignes-azur massena  # 搜站名，填配置用

# 临时找路线（周末出去、去朋友家）
node bin/navette.mjs trip 家 "Pathé Gare du Sud, Nice" --date 2026-03-07 --arrive 16:45
node bin/navette.mjs trip 家 朋友家 --tomorrow --after 11:00 --save 去朋友家 --pick 2
```

第一次会下载各个网络的时刻表（几 MB 到十几 MB），缓存在 `~/.navette/cache/`，一周更新一次（`--refresh` 强制更新）。

要走代理的环境（比如云端开发容器），Node 自带的 `fetch` 默认不读 `HTTPS_PROXY`，运行前设 `NODE_USE_ENV_PROXY=1`（Node 22.21 起）。

输出示例（编的路线）：

```
去公司 · 2026-03-04（周三）

── 坐 08:12 那班（C3 往 Grasse）
   08:00 出发
   ① L1  08:00 Masséna → 08:05 Gare Thiers  实时：准点
      或者走过去：07:59 前出门
   ② C3 往 Grasse  08:12 Nice-Ville → 08:31 Antibes  实时：晚 3 分钟   换乘 7 分钟
   ③ 1 往 Sophia  08:40 GARE SNCF ANTIBES → 09:05 …  （按时刻表）   换乘 6 分钟（按实时）
   09:05 到
```

## 作为库用

每个版本在 GitHub Release 上发一个 `navette-<版本>.tgz`，在 `package.json` 里按地址引用（和 `marketlens-core` 一样）：

```json
"navette": "https://github.com/RedCarpG/navette-commute-planner/releases/download/v0.2.0/navette-0.2.0.tgz"
```

还没发 Release 时，也可以按提交引用（npm 安装时会自动编译）：

```json
"navette": "git+https://github.com/RedCarpG/navette-commute-planner.git#<提交>"
```

发版：在本机运行 `node scripts/release.mjs`（预演）、`node scripts/release.mjs --publish`（打 tag、建 Release、上传 tgz，要装 gh）。云端会话不能建 Release。

- `navette`：全部，包括下载、缓存时刻表（要 Node 20+）和 `planFor()`。
- `navette/core`：不依赖 Node 的部分（读实时数据、算路线、认公告），能在 Cloudflare Worker 里跑。

## 个人信息

路线（家、公司、常坐的车）只放在本机的 `~/.navette/config.json`（或 `NAVETTE_CONFIG` 指的文件），**不进这个仓库**。格式见 [config.example.json](config.example.json)，里面是编的例子。

推送前 `.githooks/pre-push` 跑 `scripts/check-private.mjs`：本机的 `.private-words`（一行一个词，不进 git）里的词出现在任何文件里就不让推。新的 checkout 先跑一次：

```sh
git config core.hooksPath .githooks
```

## 数据和许可

代码是 [MIT 许可](LICENSE)。

各个网络的数据许可不同（Licence Ouverte 2.0、ODbL），用的时候注明来源：transport.data.gouv.fr 上对应的数据集。
