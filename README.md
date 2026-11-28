# ICPC / CCPC 中国队史档案

把 ICPC 中国区域赛、EC-Final 与 CCPC 的历年参赛队伍汇总成一个可检索的静态网页：**学校、队名、队员、过题数、罚时、名次**，支持按赛季/赛事筛选、关键词搜索，以及单支队伍的生涯回看。

当前收录 **187 场比赛、56,896 条参赛记录、2,120 所学校、33,495 名选手**（ICPC 127 场 + CCPC 60 场，含 **6 届 CCPC 女生专场**与 6 届 CCPC 总决赛，2009–2026 共 18 个赛季）。

数据来自 [xcpcio/board-data](https://github.com/xcpcio/board-data)（MIT），上游缺失的赛事由 [RankLand](https://rl.algoux.cn) 补齐，见 [scripts/import_rankland.py](scripts/import_rankland.py)。

## 在线页面

直接用浏览器打开 `docs/index.html`，或起一个静态服务器（浏览器对本地 `fetch` 有 CORS 限制，推荐后者）：

```bash
python -m http.server 8000 --directory docs
# 打开 http://localhost:8000
```

页面分两大类（首屏直接定位到**最近一场比赛**）：

**赛事**（成绩与搜索在同一页，没有二级标签）

- 默认显示最近一场的榜单，上方「赛事简介」卡片给出全名、日期、队伍数、题数、奖牌线；表格列为 **名次 / 奖牌 / 日期 / 赛事 / 学校 / 队名 / 队员 / 过题 / 罚时**。赛季下拉可切到某个年份或「全部赛季」，赛事下拉按 ICPC / CCPC 分组、组内按比赛时间倒序。表格分页显示，每页 50 条。
- **搜索框**就在筛选栏里：输入学校 / 队名 / 队员关键词即**跨全部赛季（含女生赛）检索**，空格分隔多个关键词取交集，结果按时间倒序、可分页；清空关键词回到赛季/赛事筛选。
- 勾选 **「仅女生赛」** 只看 6 场 CCPC 女生专场：自动切到全部赛季、赛事下拉只列女生赛，**不分页**（总共几百行）。

**排行榜**（均不分页，默认按 **金 → 银 → 铜 → 最近参赛** 排序）

- **学校**：各校奖牌数（金/银/铜）、出场次数、队伍数、最佳名次、最近参赛日期；可按奖牌/最近参赛/出场/队伍/最佳切换排序，支持搜索。
- **个人**：按「**姓名 + 学校**」区分选手，同名不同校拆成两行、同名同校自动合并；列为 姓名 / 学校 / 金 / 银 / 铜 / 参赛次数 / 最佳名次 / 最近参赛。默认列出排序后的前 500 名，输入姓名或学校即不限数量。

点表格任意一行打开详情弹窗：成绩/搜索结果看**队伍生涯**，学校榜看**该校历年战绩**，个人榜看**该选手完整参赛记录**。手机上表格自动折成卡片。

> 奖牌口径：优先取上游官方奖牌线；早期赛站缺该字段时按正式队 10% / 20% / 30% 估算。非正式队伍（打星、企业队）不计奖牌。

## 项目结构

```
scripts/
  fetch_data.py      从 xcpcio/board-data 拉取原始榜单 JSON（带缓存、重试、大小校验）
  stage_targets.py   从 board-data 检出目录里只挑 targets.json 列出的赛站，供 CI 使用
  import_rankland.py 从 RankLand 导入上游缺失的赛事（2024/2025 CCPC 女生专场）
  build_dataset.py   计算名次/罚时，聚合成前端用的精简数据
  targets.json       要抓取的赛事列表
  extra/             上游没有、由 import_rankland.py 生成的补充赛事（结构同 raw）
.github/workflows/
  update-data.yml    每周自动重建数据集并提交（也可手动触发）
docs/
  index.html         页面
  style.css
  app.js             纯原生 JS，无构建步骤、无依赖
  data/              index.json（索引）+ rows-<赛季>.json（按季懒加载）
                      careers-00..15.json（队伍生涯按学校分片，点开队伍/学校只取 1 片）
                      people-00..15.json（选手姓名分片，检索时才下载对应分片）
raw/                 原始数据缓存（不入库，约 90 MB）
```

## 用法

```bash
# 1. 抓取原始数据（首次约 90MB，之后走缓存秒级完成）
python scripts/fetch_data.py

# 2. 生成前端数据
python scripts/build_dataset.py

# 3. 本地预览
python -m http.server 8000 --directory docs
```

## 自动更新

`.github/workflows/update-data.yml` 会在**每周一 11:17（北京时间）**自动跑一遍：

1. 浅克隆 `xcpcio/board-data`；
2. `stage_targets.py` 只挑出 `targets.json` 里的赛站，避免把上游所有赛区都算进来；
3. `build_dataset.py` 重建 `docs/data/`；
4. 有变化就自动提交（`chore(data): 自动更新赛事数据 [skip ci]`），GitHub Pages 随即生效。

也可以：

- 在 Actions 页面点 **Run workflow** 手动触发；
- 改动 `scripts/targets.json` 后推送，会自动重建一次（新增赛站就靠这个）；
- 想看看上游还有哪些没收录的赛站：`python scripts/stage_targets.py --src <board-data 目录> --dest raw` 会列出候选（已排除 warmup/assets）。

更新失败时会自动开一个 issue，附运行日志链接。

> **关于赛季命名**：**赛季就是年份**，一个赛季下挂该年度的全部赛事（ICPC 与 CCPC 同年合并）。赛季名取该赛季**最早一场比赛的年份**——区域赛在秋季、总决赛在次年春季，所以「2025 赛季」会同时包含 2025 年的区域赛和 2026 年春天的 EC-Final。
>
> 上游 `xcpcio/board-data` 的目录名并不可靠（2025 年起把 `2009` 改成了 `34th`，2017 赛季还从学校名改成城市名，如 `pku_onsite` → `beijing`），因此 `targets.json` 按上游当前路径书写，赛季归属完全由 `build_dataset.py` 里的 `season_year()` 按比赛日期计算，不依赖目录名。
>
> 若上游再次改动目录，CI 会因「赛站缺失」或「场次缩水 >10%」直接失败并开 issue，而不会静默发布残缺数据。


## 数据口径

- **名次**：按 ICPC 规则重算 —— 过题数降序、罚时升序，同题同罚时并列。
- **过题数**：该队在该场比赛中 `ACCEPTED` 的不同题目数。
- **罚时**：每题首次通过的分钟数 + 20 × 通过前的错误提交次数，求和。
- **队员**：展示时按**拼音字典序**排列。上游 `members` 的顺序每场都不一样，同一支队在不同赛事里会跳变，排序后同一队始终是同一个顺序。
- **时间戳单位**：上游数据混用秒（早期）与毫秒（2020 后），构建脚本按最大值自动判别。
- **学校名**：新赛站存放在独立的 `organizations.json`，用 `organization_id` 关联；缺失学校或队名的记录会被丢弃（约 0.1%）。
- **非正式队伍**（打星、企业队等）保留并标注「非正式」。
- **赛事名**：页面统一显示短名（如 `ICPC 51st 沈阳`、`CCPC 12th 女生专场`），由前端从上游全名里解析届次/类型/城市得到；全名保留在悬停提示与「赛事简介」卡片里。
- **补充数据**：上游 `xcpcio/board-data` 缺 CCPC 2024/2025 女生专场（10th/11th）与这两届总决赛，也完全没有 CCPC 2018/2019 赛季。其中前四场已由 `scripts/import_rankland.py` 从 RankLand 导入到 `scripts/extra/`（转换后重算罚时与 RankLand 逐队一致），CCPC 2018/2019 因上游与 RankLand 的旧版数据格式差异暂未收录。
- **队员缺失**：上游约 73 场（37.8% 记录）的 `team.json` 根本没有 `members` 字段。`scripts/backfill_members.py` 从 RankLand 回填了其中 44 场、1,628 条队伍，写入 `scripts/extra/members.json`（按「学校+队名」精确匹配，且要求整场队伍集合重合 ≥70% 才采用）；其余场次公开数据里确实没有队员信息，表格显示「—」。
- **奖牌数据差异**：2021、2023 两届的奖牌线与 RankLand 的计算值略有出入（如 2021 上游 26/52/78 vs RankLand 26/53/76），页面保留上游官方配置。
- **重复赛事**：上游把部分比赛复制到了多个目录（例如 41st 与 42nd 各存一份、`ccniit_onsite` 与 `ccniit_onsite000`），还有「子集版」（268 队的邀请赛被 471 队的合并榜单完整包含）。构建时按队伍集合重合度 **≥90% 判为同一场**，只保留队伍最全的一份，避免重复计数。
- **奖牌**：优先取上游 `config.medal`（`official` 分组的累计名次，如金 30 / 银 60 / 铜 90），只有正式队伍显示；早期赛站缺该字段时按正式队 **10% / 20% / 30%** 估算（徽章为虚线描边，与官方数据区分）。
- **日期**：表格里的「日期」是该场开始时间（UTC+8 展示为 YYYY-MM-DD）；上游缺时间时可能显示占位日期。
- 世界总决赛不在收录范围（上游学校字段普遍缺失，且不属于中国赛区）。
- **在线赛/网络预选赛不在收录范围**（参赛队动辄上千，且不属于现场赛）；上游的 `provincial-contest/`（省赛）与 `camp/`（训练营）也暂不收录。

## 已知限制

- 覆盖受上游数据限制：以 2009 年至今的中国赛站为主，早期赛站官方榜单多为 PDF/图片，未被收录。
- 同一队伍不同年份可能改名，页面按「学校 + 队名」聚合生涯，因此改名会拆成两条记录。
- 部分赛站缺少 run 数据，该场队伍过题数会显示为 0。

### 队员数据调研（2026-11）

约 34.5% 的记录没有队员姓名，逐一核过以下来源：

| 来源 | 有队员名单？ | 结论 |
|---|---|---|
| `xcpcio/board-data`（当前 main） | ❌ 73 场的 `team.json` 没有 `members` 字段 | 缺失的根源 |
| `xcpcio/board-data`（git 历史，2021 年原始提交） | ❌ 从来没有过 | 无法回溯 |
| `xcpcio/board-data` 其它分支 | ❌ 只有 gh-pages / rating-data | 无 |
| RankLand（rl.algoux.cn） | ⚠️ 一部分 | **已用于回填 44 场 / 1,825 行** |
| PTA（pintia.cn） | ❌ 接口全在登录态 | 公开页面只有前端壳 |
| QOJ（qoj.ac） | ❌ 直接 403 | 不可用 |
| Codeforces Gym / UCup 镜像 | ❌ 只有队名 | 无队员 |
| acmicpc.info | ❌ 资讯站 | 无 |
| xcpcio 参赛手册 PDF | ❌ 只有「学校/队名/赛场/座位」 | 已验证两本，无队员列 |

结论：剩余约 1.9 万行队员信息在任何公开结构化数据里都不存在。要补只能拿到**主办方裁判系统导出的队伍名单**（DOMjudge `team.tsv` 等）或 PTA 账号权限。

## 实现备注

本机环境访问 `github.com`（443）不稳定、`raw.githubusercontent.com` 与 `cdn.jsdelivr.net` 被重置，因此抓取走 `api.github.com` 的 **git blobs API**（`/contents` 对超过 1MB 的文件会返回空内容，不可用）。

`docs/index.html` 里引用的是 `app.js?v=` / `style.css?v=` 带版本号的地址：GitHub Pages 对静态资源缓存 10 分钟，改完前端记得同步改这个版本号。同时 `app.js` 对所有 DOM 绑定做了缺元素保护（`on()` / `onBody()`），所以即使浏览器拿到的是旧 HTML，也只会降级而不会整页报错。

## 许可

代码 MIT。数据来自 [xcpcio/board-data](https://github.com/xcpcio/board-data)，同样以 MIT 发布（Copyright © 2020-present XCPCIO），原始榜单版权归各赛事主办方所有。转载或再分发请保留出处与许可声明。
