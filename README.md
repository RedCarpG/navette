# Navette

查通勤：时刻表、实时晚点、罢工和异常，按你存好的路线算「几点出门、换乘赶不赶得上」。数据全部来自公开的交通开放数据（GTFS 时刻表、GTFS-RT 实时数据），不抓 App、不登录账号。

- 一个核心库 + 命令行：不依赖任何别的程序，自己就能用。
- [Cirra](https://github.com/RedCarpG/cirra-deskpet) 的「通勤」插件（cirra-plugins 的 `plugins/commute`）用它来提醒。
- 现在支持法国 PACA 大区（尼斯、Cannes、Antibes、Sophia、摩纳哥一带）的网络，见 [networks/fr-paca.json](networks/fr-paca.json)；以后加巴黎（IDFM PRIM）和别的城市。

> 状态：设计和数据源核实（2026-12-01）；代码还没开始写。设计见 [docs/design.md](docs/design.md)。

## 个人信息

路线（家、公司、常坐的车）只放在本机的 `~/.navette/config.json`（或 `NAVETTE_CONFIG` 指的文件），**不进这个仓库**。格式见 [config.example.json](config.example.json)，里面是编的例子。

推送前 `.githooks/pre-push` 跑 `scripts/check-private.mjs`：本机的 `.private-words`（一行一个词，不进 git）里的词出现在任何文件里就不让推。新的 checkout 先跑一次：

```sh
git config core.hooksPath .githooks
```

## 数据和许可

各个网络的数据许可不同（Licence Ouverte 2.0、ODbL），用的时候注明来源：transport.data.gouv.fr 上对应的数据集。
