# Navette

查通勤：时刻表、实时晚点、罢工和异常，按你存好的路线算「几点出门、换乘赶不赶得上」。数据全部来自公开的交通开放数据（GTFS 时刻表、GTFS-RT 实时数据），不抓 App、不登录账号。

- 一个核心库 + 命令行：不依赖任何别的程序，自己就能用。
- [Cirra](https://github.com/RedCarpG/cirra-deskpet) 的「通勤」插件（cirra-plugins 的 `plugins/commute`）用它来提醒。
- 现在支持法国 PACA 大区（尼斯、Cannes、Antibes、Sophia、摩纳哥一带）的网络，见 [networks/fr-paca.json](networks/fr-paca.json)；以后加巴黎（IDFM PRIM）和别的城市。

> 状态：0.1 开发中（2026-12-01）：命令行 `plan`、`stops`、`feeds` 能用；异常公告只是初版。设计见 [docs/design.md](docs/design.md)。

## 用法

```sh
npm install && npm run build
cp config.example.json ~/.navette/config.json   # 改成自己的路线
node bin/navette.mjs plan --tomorrow           # 明天每条路线怎么走
node bin/navette.mjs plan 路线名                 # 今天（带实时数据）
node bin/navette.mjs stops lignes-azur massena  # 搜站名，填配置用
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

## 个人信息

路线（家、公司、常坐的车）只放在本机的 `~/.navette/config.json`（或 `NAVETTE_CONFIG` 指的文件），**不进这个仓库**。格式见 [config.example.json](config.example.json)，里面是编的例子。

推送前 `.githooks/pre-push` 跑 `scripts/check-private.mjs`：本机的 `.private-words`（一行一个词，不进 git）里的词出现在任何文件里就不让推。新的 checkout 先跑一次：

```sh
git config core.hooksPath .githooks
```

## 数据和许可

各个网络的数据许可不同（Licence Ouverte 2.0、ODbL），用的时候注明来源：transport.data.gouv.fr 上对应的数据集。
