```markdown
# 离线牌馆 · 掼蛋 & 双升 80分

> **🎮 直接游玩 / 手机添加到主屏幕入口**：https://cyc-sync.github.io/card-hub/

零外部依赖的纯前端离线 PWA 牌馆，一次添加到主屏幕即可在无网/飞行模式下畅玩 **离线掼蛋** 与 **离线双升（80分）**，掼蛋内置 **DanZero 强化学习 AI**（四档可调，v14 混合残局搜索 + 防炸队友护栏）、纯 Web Audio 合成音效、记牌器、本地统一存档备份，以及**同 WiFi 局域网双人队友 WebRTC 直连**（4 位数字房间号秒连，支持断线自动重连保留牌局）。

## 目录结构

```text
card-hub/
├── index.html                  # 离线牌馆外壳（懒加载游戏、PWA 更新、统一 JSON 备份/恢复）
├── manifest.json               # Web App Manifest（含 any / maskable 图标）
├── sw.js                       # Service Worker（同源 Cache-First + 安全校验防门户污染，PWA v14）
├── icon-180.png                # iOS apple-touch-icon (180x180)
├── icon-192.png                # PWA 图标 (192x192)
├── icon-512.png                # PWA 图标 (512x512)
├── icon-maskable-512.png       # Maskable 安全区图标 (512x512)
├── games/
│   ├── guandan.html            # 离线掼蛋主界面与 AI
│   └── shuangsheng.html        # 离线双升 80 分主界面与 AI
├── shared/
│   ├── sound.js                # 共享 Web Audio 离线音效引擎
│   ├── guandan-engine.js       # 掼蛋纯规则引擎（UMD：浏览器 + Node 测试共用）
│   ├── shuangsheng-engine.js   # 双升纯规则引擎（UMD：浏览器 + Node 测试共用）
│   ├── danzero-weights.js      # 生成物：DanZero Q 网络权重（fp16 base64，约 3.5MB）
│   ├── danzero-net.js          # Q 网络前向计算（UMD）
│   ├── guandan-actions.js      # 合法动作枚举（移植参考实现，UMD）
│   ├── danzero-encoder.js      # 567 维特征编码 + 每座位历史跟踪（UMD）
│   ├── danzero-ai.js           # 对接层：局面 → 特征 → Q → 档位选牌（含残局搜索 + 防炸队友护栏）
│   └── guandan-endgame.js      # 残局搜索模块（UMD）：全档位一手清场、大师档 2/3 手必胜搜索
├── scripts/
│   ├── build-singlefile.mjs    # 单文件离线 HTML 打包脚本（输出到 dist/）
│   ├── arena.mjs               # 无界面对局模拟器（胜率/耗时统计）
│   └── calibrate.mjs           # 四档「对大师胜率」标定
├── tools/danzero/              # 一次性离线 Python 工具（不进 PWA 包）
│   ├── export_weights.py       # ckpt → shared/danzero-weights.js
│   ├── dump_golden.py          # 参考实现自对弈 → 黄金样本
│   └── requirements.txt
└── tests/
    ├── rules.test.mjs          # 核心规则与边界条件单元测试
    ├── danzero-golden.test.mjs # 与 Python 参考实现逐位一致的编码/网络/动作枚举
    ├── danzero-ai.test.mjs     # 对接层合法性、存档往返与档位行为
    └── guandan-endgame.test.mjs # 残局搜索模块 19 项单元测试
```

## 核心特性

### 离线掼蛋
- **完整规则**：竖排叠放 / 横排一屏自适应理牌、一键理牌（自动整理天王炸/同花顺/炸弹/钢板/三连对/顺子到最左）、三种排序切换（`按点数` / `按牌型` / `按花色`）、置左分组锁定、红桃级牌逢人配、进贡还贡与抗贡、接风、双下/单下/平局升级、打 A 决胜及可选「三不过 A 降回打 2」。
- **逢人配与边界支持**：支持三带二带对王（`777 + 小王小王/大王大王`），以及百搭多义牌型（如 `7788 + 双配` 在跟牌时自动按上家牌型识别为钢板或三连对）。
- **DanZero 强化学习 AI（v14 混合架构）**：内置 DanZero（arXiv:2210.17087）Q 网络 + 残局必胜搜索 + 防炸队友护栏，四档共用同一模型、只改变选牌策略，强弱用「对大师胜率」标定（见下文「AI 说明」）。
- **交互与牌桌提示**：桌面中央实时轮次罗盘（`👇 轮到你` / 方向指示 / `要不起` 高亮提醒）、当前最大牌（`★ 最大`）与 `报单!` / `报双!` 警示、轻柔轮到音效、点牌桌空白处取消选牌、单步悔牌（`悔牌`）、上一轮出牌回看（`上轮`）、记牌器（含 `♥配` 剩余提示）、同花顺高亮与逢人配智能推荐。

### 离线双升（80分）
- **完整规则**：发牌亮主/反主（支持大花色级牌对反小花色对子）、扣底 8 张、甩牌验证（含失败强制出最小牌型）、拖拉机跟牌强制校验、主牌毙牌、末轮抠底加倍及可选「必打 5 / 10 / K」。
- **交互与牌桌提示**：25/33 张手牌一屏自适应不裁剪、滑动连选、双击自动选中整组对子或拖拉机、点牌桌空白处取消选牌、中央实时提示当前出牌方与需跟花色/张数（及无门可垫/主毙提醒）、单步悔牌、上一轮出牌回看、庄家底牌偷看、记牌器（自动排除玩家坐庄扣底并动态显示当前副牌最大牌 `A`/`K`）。

### 同 WiFi 局域网双人队友联机
- **4 位房间号极速配对 & 断线重连**：房主点击创建房间生成 4 位数字房间号，队友输入这 4 位数字即可秒连；配对后游戏数据全程通过 WebRTC DataChannel 在同 WiFi 局域网内 P2P 直连，与好友坐对家共同对抗两位 AI 对手（掼蛋与双升 80 分通用）。意外断线或锁屏时保留当前牌局并支持自动/一键重连（队友刷新网页会自动预填原房号）。
- **彻底断外网兜底 & 存档隔离**：若处于无外网的纯内网/热点环境，可展开弹窗底部的离线手动/二维码配对（`CH1` / `CH2`）；联机对局期间不会覆盖本地单机自动存档，手动断开后自动切回单机 AI。

## 本地测试与单文件构建

需要 Node.js 20+（无需 `npm install` 任何第三方包）：

```bash
# 运行规则引擎单元测试（43 项，含 19 项残局单元测试）
npm test

# 构建可 file:// 直开的单文件离线版 -> dist/offline-card-hub-standalone.html (~4065.4 KB)
npm run build:singlefile
```

## AI 说明（DanZero 强化学习模型 · v14 混合架构）

掼蛋的四档 AI 由**同一个** DanZero Q 网络驱动，不再使用规则 if/else 分档。v14 在此基础上叠加**残局必胜搜索**与**防炸队友护栏**，形成混合决策架构：

- **Q 网络**：`567 → 512 → 512 → 512 → 512 → 512 → 1`，Tanh 激活，输入是 `[手牌54 | 逢人配标志12 | 其余三家未出的牌54 | 最近他人动作54 | 队友最后动作54 | 下家/对家/上家已出牌 54×3 | 三家剩牌 one-hot 28×3 | 己方级牌13 | 对方级牌13 | 当前级牌13 | 候选动作54]`，共 567 维；每个合法动作算一个 Q 值。
- **推理**：纯 JS（`shared/danzero-net.js`）逐层前向，权重是 fp16 常量表（`shared/danzero-weights.js`，约 3.5MB 的 base64），因此 `file://` 直开、离线、PWA 缓存都能用。
- **规则**：合法动作枚举（`shared/guandan-actions.js`）与特征编码（`shared/danzero-encoder.js`）是从参考实现逐行移植的，并与 Python 端做了**逐位一致**校验；最终出手仍由本项目的规则引擎复核（`analyzePlay` + `canBeat`），不合法的候选会被剔除。
- **残局搜索（v14 新增）**：`shared/guandan-endgame.js` 提供 `findEndgameMove`，全档位一手清场必出；大师档额外支持 2 手领出/接牌必胜 + 3 手领出必胜搜索，补上了纯 Q 网络贪心在残局的短板。
- **防炸队友护栏（v14 新增）**：非大师档（1–3 档）等价牌型 `(type, power, len)` 去重后再 `topK` + 安全采样池 `ε` 过滤（禁止非必胜炸队友、禁止领出空炸、禁止面对 ≤9 小单张且有非炸单张可压时 `ε` 随出 PASS）；大师档混用残局搜索 + 防炸队友护栏。实测 v14 侧炸队友 **0 次**（v12 侧 21 次）。
- **兜底**：权重缺失/解码失败/决策异常时自动回退到原规则 AI，并在控制台打印一次原因。

### 四档分档（v14 标定，对大师胜率）

四档共用同一网络，仅改变「从 Q 值里挑哪个动作」的策略：`p_i ∝ exp((q_i − max q)/τ)`，只在 Q 最高的前 K 个里采样，另以概率 ε 在前 K 个里均匀随机（模拟失误）。大师档叠加残局必胜搜索。

| 档位 | τ | K | ε | 目标胜率 | 实测（每档 400 局，95% 置信区间） |
|---|---|---|---|---|---|
| 新手 | 0.16 | 6 | 0.15 | 15% | **19.5%**（15.9%–23.7%） |
| 普通 | 0.12 | 5 | 0.10 | 30% | **28.75%**（24.5%–33.4%） |
| 老手 | 0.11 | 3 | 0.03 | 42% | **40.25%**（35.6%–45.1%） |
| 大师 | 贪心 argmax + 残局必胜搜索 + 防炸队友护栏 | — | — | 50%（定义） | 贪心 + 残局搜索 |

三档实测值单调递增（19.5% < 28.75% < 40.25%）；大师档为贪心 argmax + 残局搜索，50% 是定义值而非实测值。原始数据见 `tools/danzero/out/calibration.json`。
单局按「头游所在队获胜」判定，每局交换座位以抵消位置偏差。

### v14 基准对照（200 局交换座位，seed=101）

| 对照 | 结果 | 单步耗时 | 剔除率 | 炸队友 | 残局命中 |
|---|---|---|---|---|---|
| `v14 大师 vs v12 纯 DanZero` | **106/200（53.00%，95% CI 46.1%–59.8%）** | 24.65 ms | 0.088% | v14 侧 **0 次** / v12 侧 21 次 | 418 次 |
| `v14 大师 vs 本项目旧规则大师` | **112/200（56.00%，95% CI 49.1%–62.7%）** | 13.10 ms | 0.042% | **0 次** | 444 次 |

> v14 侧炸队友 0 次，护栏生效；v12 侧炸队友 21 次，说明防炸队友护栏是 v14 的实质改进点。残局搜索补上了纯 Q 网络贪心在残局的短板。

### 外部对照组（不和自己人打）

「大师」是不是只在自家四档里称王？用三组**独立**对手验过：

| 对手 | 性质 | 局数 | 单局胜率 | 95% CI |
|---|---|---|---|---|
| 参考实现 DanZero（同权重 torch 版） | 同一模型、另一份实现 | 314 | **45.5%** | 40.1–51.1 |
| base2 | 大赛规则 agent（最强） | 347 | **44.7%** | 39.5–49.9 |
| base3 | 大赛规则 agent | 302 | 66.9% | 61.4–72.0 |
| base5 | 大赛规则 agent | 274 | 69.0% | 63.3–74.2 |
| base7 | 大赛规则 agent | 272 | 70.2% | 64.5–75.3 |
| base1 | 大赛规则 agent | 248 | 73.0% | 67.1–78.1 |
| base4 | 大赛规则 agent | 240 | 77.1% | 71.4–82.0 |
| base6 | 大赛规则 agent | 180 | 93.9% | 89.4–96.6 |
| base8 | 大赛规则 agent | 171 | 99.4% | 96.8–99.9 |
| **本项目旧规则 AI（真·大师档）** | `decideAIMove`，从 `guandan.html` 原样提取 | 260 | **60.0%** | 54.0–65.8 |

- base1–base8 是第 1 届中国掼蛋 AI 大赛的前 8 名规则 agent（`git clone` 参考仓库后由 `tools/danzero/arena_py.py` 直接驱动，含进贡还贡与完整升级流程）。
- 对本项目旧 AI 的对照在 `scripts/arena.mjs` 里进行：`tools/legacy-ai-loader.mjs` 把 `games/guandan.html` 里真正的 `decideAIMove` 连同一套完整记牌器状态提取出来跑，**不是**另写的近似品。旧 AI 自己打自己 45%（40 局），说明这套提取没有削弱它。

**结论（不好听但真实）**：

1. **不是只赢自己**——对 8 个独立规则 agent 里 7 个都是明显优势（67%–99%），与最强的 base2 打平（44.7%），与参考 DanZero 也打平（45.5%，说明移植等价）。
2. **但也没有碾压**——对本项目自己的旧规则 AI 只有 **60%**，低于规划里「DanZero 大师 ≥70%」的验收线。
3. 原因基本清楚：旧 AI 有**记牌器 + 末局两手/三手必胜搜索**，这些是硬计算；DanZero 是**纯策略网络贪心 argmax，没有搜索**，所以残局里会被规则 AI 抢回一部分胜率。
4. 因此「大师」的真实定位是**在现有规则 AI 之上小幅变强**，而不是压倒性替换。v14 的残局搜索已补上部分残局短板（`v14 大师 vs 旧规则大师` 56.00%），进一步拉开差距需要「Q 网络 + 更深残局搜索」的混合。

复现命令：

```bash
# 外部规则 agent 全表（12 进程并行，含进贡，约 18 分钟）
python tools/danzero/batch.py --matches 32 --shards 4 --concurrency 12

# 逐决策 A/B：JS 移植 vs 参考 torch 版（期望 0 分歧）
python tools/danzero/fidelity_check.py --deals 6 --seed 5

# 对本项目旧规则 AI（真·大师档）
node scripts/arena.mjs --a 4 --b legacy --games 70 --seed 601 --shard 1/2
```

标定用 `scripts/arena.mjs`（无界面模拟器，牌局流程与 `guandan.html` 的 `advanceTurn/checkRoundOver` 一致）：

```bash
# 单点对局：team A（档位 a）对 team B（档位 b）
node scripts/arena.mjs --a 3 --b 4 --games 400 --seed 11

# 网格标定 / 复现最终档位
node scripts/calibrate.mjs --games 150 --concurrency 12
node scripts/calibrate.mjs --verify --games 400 --concurrency 12 --shards 4
```

### 重新生成权重与黄金样本（一次性，可选）

```bash
git clone https://github.com/Choysang/rlcard-guandan tools/danzero/vendor/rlcard-guandan
python -m pip install -r tools/danzero/requirements.txt   # numpy / rlcard / torch(cpu)

python tools/danzero/export_weights.py     # -> shared/danzero-weights.js + out/weights_f32.bin
PYTHONHASHSEED=0 python tools/danzero/dump_golden.py --deals 30 --keep 10 --seed 42
```

> `PYTHONHASHSEED=0` 是必需的：参考实现用 `set()` 迭代生成动作，Python 默认的字符串哈希随机化会让同一 seed 的牌局不可复现。

`npm test` 中的 `danzero-golden.test.mjs` 会用这些黄金样本验证：编码逐位一致（T1）、网络 Q 值与 argmax 一致（T2/T2b，fp16 一致率 100%）、合法动作集合与参考实现完全相同（T3）。

### 性能

单步决策耗时几乎只取决于**合法动作数**（`danzero-net` 对每个候选动作各跑一次 4 层 512×512 全连接，约 1.4ms/动作）：

| 合法动作数 | 实测耗时 | 占比（666 个真实决策点） |
|---|---|---|
| 10 | ≈20ms | 80% 的回合 ≤20 个动作 |
| 36（平均） | ≈45ms | — |
| 100 | ≈134ms | p90 = 77 个动作 ≈ 110ms |
| 300 | ≈400ms | p95 = 168 个动作 ≈ 250ms |
| 700 | ≈890ms | p99 = 654；最坏 1213 个（领出 + 逢人配 + 多炸弹） |

即 **p95 约 250ms**，低于规划里「p95 > 400ms 才上 Worker」的门槛，因此默认同步计算；
只有极少数「领出且手牌极复杂」的回合会出现 1 秒级的一次性停顿。
若要在低端机上进一步优化，可把前向计算搬进内联 Blob Web Worker（`file://` 下可用），见 `docs/DANZERO_INTEGRATION_PLAN.md` C5。

实施过程、踩坑记录与外部对照的完整数据见 [`docs/AI_UPGRADE_LOG.md`](docs/AI_UPGRADE_LOG.md)；v14 升级与 Gate A0 审计（PerfectDan 权重体检 + 0% 胜率止损）见 [`docs/AI_UPGRADE_V14_LOG.md`](docs/AI_UPGRADE_V14_LOG.md)。

## 第三方声明

- **DanZero**（论文 *DanZero: Mastering GuanDan Game with Reinforcement Learning*, arXiv:2210.17087）。
- 权重与参考实现来自 **https://github.com/Choysang/rlcard-guandan**（MIT License），本仓库仅使用其 `guandan_rlcard/baselines/danzero/` 下的模型权重与算法行为，并按 MIT 要求保留出处说明。
- 原始代码仓库 `submit-paper/Danzero_plus`（未提供许可证）未被使用。
- `shared/guandan-actions.js`、`shared/danzero-encoder.js` 是对上述 MIT 代码的移植（含注释说明每一处规则差异的由来）。

## PWA 部署说明

- 线上游玩地址：https://cyc-sync.github.io/card-hub/
- 也可将仓库根目录作为静态站点托管（如 GitHub Pages、Cloudflare Pages、Nginx），通过 HTTPS 访问即可触发 Service Worker 离线缓存。iOS Safari 点击「分享 → 添加到主屏幕」即可全屏离线游玩。
```