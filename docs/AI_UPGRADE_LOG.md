# DanZero AI 升级 · 实施记录

> 对应规划：[`docs/DANZERO_INTEGRATION_PLAN.md`](./DANZERO_INTEGRATION_PLAN.md)
> 记录时间：2026-12-05　执行者：DeepSeek Harness（lead agent）

## 0. 一句话结论

掼蛋四档 AI 已从「规则 if/else」换成 **DanZero 强化学习 Q 网络**（纯 JS 推理、离线可用、单文件版可用）。
移植与参考实现**逐位一致**（编码 666 个决策点全等、网络 Q 值误差 3e-6、合法动作集合完全相同、实机 528 个决策 0 分歧）。
四档用「对大师胜率」标定并实测落在 14.75% / 31.25% / 40.75%。
**外部对照的结论是诚实的：明显强于 7/8 个大赛规则 agent，与最强的 base2 打平，但只比本项目旧规则 AI 强 60%**，低于规划里 ≥70% 的验收线（原因见 §5）。

## 1. 交付物清单

### 新增（9 个）

| 文件 | 职责 |
|---|---|
| `shared/danzero-weights.js` | 生成物：fp16 base64 权重（3.5MB） |
| `shared/danzero-net.js` | Q 网络前向；首层按「状态 513 + 动作 54」拆分，动作部分只算非零项 |
| `shared/danzero-encoder.js` | 567 维特征编码 + 每座位历史跟踪（`DanzeroObserver`） |
| `shared/guandan-actions.js` | 合法动作枚举（移植 `judger.py` + `action_compare.py`） |
| `shared/danzero-ai.js` | 对接层：局面 → 特征 → Q → 档位选牌 + 规则复核 |
| `tools/danzero/export_weights.py` | ckpt → `shared/danzero-weights.js` + fp32 参考 |
| `tools/danzero/dump_golden.py` | 参考实现自对弈 → 黄金样本 |
| `scripts/arena.mjs` / `scripts/calibrate.mjs` | 无界面对局模拟器 / 档位标定 |
| `tools/legacy-ai-loader.mjs` | 从 `guandan.html` 原样提取旧规则 AI（外部对照用） |

### 新增（验证与外部对照工具）

| 文件 | 职责 |
|---|---|
| `tools/danzero/bridge.mjs` | NDJSON 桥：让 JS 推理跑进参考 Python 环境 |
| `tools/danzero/js_agent.py` | 参考环境里的 JS 座位包装（含每局重置） |
| `tools/danzero/arena_py.py` | 混合座位对局器（含进贡、完整升级流程） |
| `tools/danzero/batch.py` | 并行批量对照 + 合并置信区间 |
| `tools/danzero/fidelity_check.py` | 逐决策 A/B（JS vs 参考 torch） |
| `tools/danzero/diff_features.py` | 定位特征分歧到具体 567 维分段的哪一段 |

### 新增（测试）

| 文件 | 覆盖 |
|---|---|
| `tests/danzero-golden.test.mjs` | T1 编码逐位一致 / T2 Q 值 / T2b fp16 argmax / T3 动作集合 |
| `tests/danzero-ai.test.mjs` | 对接层合法性、存档往返、档位行为、领出不许过牌 |
| `tests/fixtures/danzero/deal_*.json` | 8 局真实对局、666 个决策点（3.3MB） |

### 修改（6 个）

| 文件 | 改动 |
|---|---|
| `games/guandan.html` | 5 个 script 引入；`dzTrace`/`dzObservers`/`dzStats` 状态；存档/读档/悔牌纳入；`decideAIMoveSmart` 新入口；旧 AI 降级为兜底；设置页与规则弹窗文案 |
| `sw.js` | `CACHE_NAME` v11 → v12，ASSETS 增加 5 个文件 |
| `scripts/build-singlefile.mjs` | 修 CRLF 导致的 marker 匹配失败（原 bug）、注入时保持文件原有换行风格 |
| `.gitignore` | 忽略 `tools/danzero/vendor`、`tools/danzero/out`、`__pycache__` |
| `package.json` | 增加 `arena` / `calibrate` 脚本 |
| `README.md` | AI 说明、标定表、外部对照表、性能实测、第三方声明 |

## 2. 实施过程

### 2.1 环境（本机原本没有 Node）

- `C:\Users\cyc\.local\nodejs`（portable 解压 v26.14.0，未装进系统 PATH，测试时临时前置）
- Python 用 miniconda 3.14 + `numpy` / `rlcard` / `torch(CPU)`；`pip` 默认清华源没有 `rlcard`，改用 `-i https://pypi.org/simple` 装成功
- `git clone` 参考实现到 `tools/danzero/vendor/rlcard-guandan`（MIT）

### 2.2 阶段 A：权重与黄金样本

- ckpt 是 **pickle 里的 12 个 numpy 数组**（TF 布局 `[in,out]`），不需要 torch 即可导出
- `export_weights.py` 校验形状 `[567,512] … [512,1]`，产出 fp16 JS（2.68MB 二进制 → 3.58MB base64）与 fp32 参考
- `dump_golden.py` 跑 4 个 `DanzeroAgent` 自对弈，逐决策记录 msg / x_batch / Q / argmax，输出紧凑 JSON（动作编码为 `type|rank|cards`，trace 每局只存一次，用 `eventCount` 指向前缀）
- **坑 1**：参考实现用 `set()` 迭代生成动作，Python 字符串哈希随机化会让同一 seed 不可复现 → `PYTHONHASHSEED=0` 必须设置（已写进 README 与工具注释）

### 2.3 阶段 B：JS 移植 + 逐位一致

按 `danzero-net.js → danzero-encoder.js → guandan-actions.js` 顺序移植，边移植边用黄金样本校验。这期间修掉的问题：

| 问题 | 现象 | 原因 |
|---|---|---|
| matmul 漏加 bias | Q 值全错但形状正确 | 循环里只做了 `A·B`，忘了 `+b` |
| 4 路展开越界 | Q 出现 NaN | `out` 不是 4 的倍数时尾部写越界 |
| 领出判定 | 5/666 个决策动作集合不符 | 掼蛋「三家都过 + 持牌者已出完」时 `greaterPos` 是**脏值**（接风时 `greater_player=None` 但没有刷新 public 状态），必须用「trace 末尾连续 3 个 PASS」补判 |
| PASS 语义 | 一度把 PASS 当成「全 0」 | 参考实现里 trace 的 PASS 会被改写成 `-1`，`card2array([-1])` 是**全 -1**；而 `actionList` 里的 PASS 是全 0。两者必须分开处理 |

最终：**T1 666/666 哈希全等、T2 最大误差 3.2e-6 且 argmax 45/45、T3 666/666 动作集合完全相同**。

### 2.4 阶段 C：接入 `guandan.html`

- script 顺序：`danzero-weights → danzero-net → guandan-actions → danzero-encoder → danzero-ai`（权重必须是全局变量，`file://` 下不能 fetch）
- `dzTrace` 记录**每一手出牌与过牌**（DanZero 格式），`dzObservers` 记录每座位历史；两者都是纯 JSON，进 `serializeGameState()`，因此自动存档 / 三个存档位 / 悔牌栈全部天然覆盖
- 旧存档没有这两个字段 → 读档时置空（少一点历史信息，但不会崩）
- 权重懒加载（首次 AI 回合前解码一次，约 20–40ms），副作用：首次出手略慢
- `decideAIMoveSmart()`：DanZero 决策 → 异常/未就绪 → 回退 `decideAIMove`（console.error 只打一次）
- **偏离规划**：规划 C3 建议「无状态重放」（每次决策重放整局历史）。实测改为「有状态观察者 + 序列化进存档」：等价性由存档往返测试保证（`tests/danzero-ai.test.mjs`），且快得多

### 2.5 阶段 D：标定

两轮网格搜索（每点 70 → 150 局），最终每档 400 局复验：

| 档位 | τ | K | ε | 目标 | 实测（95% CI） |
|---|---|---|---|---|---|
| 新手 | 0.10 | 8 | 0.25 | 15% | 14.75%（11.6–18.6） |
| 普通 | 0.12 | 5 | 0.10 | 30% | 31.25%（26.9–36.0） |
| 老手 | 0.08 | 3 | 0.03 | 42% | 40.75%（36.0–45.6） |

> 注意：档位强弱来自 `(τ, K, ε)` 的**组合**，不是 τ 单独决定——新手 τ 比普通小，但 K 更大、ε 更高，所以更弱。

### 2.6 阶段 E：外部对照（关键）

因为「自己给自己标定」有循环论证风险，补了三组独立对手：

1. **参考实现 DanZero 本体**（同权重 torch 版，跑在参考环境里）：逐决策 A/B **528/528 完全一致**，对局 45.5%（CI 40–51，等价于 50%）
2. **base1–base8**（第 1 届中国掼蛋 AI 大赛前 8 名规则 agent，参考仓库自带）：见 §4
3. **本项目旧规则 AI**（从 `guandan.html` 原样提取 `decideAIMove` + 完整记牌器状态）：260 局 60.0%

## 3. 与规划的偏差

| 规划 | 实际 | 原因 |
|---|---|---|
| C3 无状态重放 | 有状态观察者 + 序列化存档 | 等价性可测，性能好得多 |
| fp16 权重若 argmax 一致率 <99% 改 fp32 | fp16 实测 100% 一致 | 无需改 |
| 单步 p95 > 400ms 则上 Worker | p95 ≈ 250ms | 未达门槛，保持同步 |
| D3 用 arena 的简化模拟器标定 | 标定仍在 JS arena；但外部对照额外引入 Python 参考环境 | 参考环境才有进贡与真实升级流程 |
| 验收「DanZero 大师 vs 旧规则大师 ≥ 70%」 | **60.0%** | 未达标，见 §5 |
| D4 按钮下方小字显示胜率 | 已在设置面板加一行说明 | 未逐按钮加，避免 UI 拥挤 |

## 4. 外部对照结果（含进贡、完整升级流程）

| 对手 | 性质 | 局数 | 单局胜率 | 95% CI | 系列赛胜率 |
|---|---|---|---|---|---|
| 参考 DanZero | 同模型另一实现 | 314 | 45.5% | 40.1–51.1 | 28.1% |
| base2 | 大赛规则 agent（最强） | 347 | 44.7% | 39.5–49.9 | 46.9% |
| base3 | 大赛规则 agent | 302 | 66.9% | 61.4–72.0 | 87.5% |
| base5 | 大赛规则 agent | 274 | 69.0% | 63.3–74.2 | 96.9% |
| base7 | 大赛规则 agent | 272 | 70.2% | 64.5–75.3 | 100% |
| base1 | 大赛规则 agent | 248 | 73.0% | 67.1–78.1 | 100% |
| base4 | 大赛规则 agent | 240 | 77.1% | 71.4–82.0 | 100% |
| base6 | 大赛规则 agent | 180 | 93.9% | 89.4–96.6 | 100% |
| base8 | 大赛规则 agent | 171 | 99.4% | 96.8–99.9 | 100% |
| **本项目旧规则 AI** | 原样提取，无进贡的单局 arena | 260 | **60.0%** | 54.0–65.8 | — |

（`scripts/arena.mjs` 不含进贡，双方同等条件；旧 AI 自打自 45%/40 局，说明提取没有削弱它。）

## 5. 结论与定位

1. **不是自证**：对 8 个独立规则 agent 中 7 个明显占优（67%–99%），与最强 base2 打平，与参考 DanZero 打平（证明移植等价）。
2. **但也没有碾压**：对本项目旧 AI 只有 60%，低于规划 70% 的验收线。
3. **原因**：旧 AI 有**记牌器 + 末局两手/三手必胜搜索**（硬计算）；DanZero 大师档是**纯策略网络贪心 argmax，没有任何搜索**，残局会被抢回一部分胜率。
4. **定位**：大师 = **在现有规则 AI 之上小幅变强**，不是压倒性替换。四档的作用是「把同一个模型调出 15%/30%/42%/最优」的**拟真难度梯度**，其中低档的失误来自「在高分候选里带温度采样 + 随机乱挑」，属于有轮廓的疏忽而非乱出牌。

若要继续提升绝对强度，推荐方向是「Q 网络 + 残局浅搜索」混合（复用旧 AI 的搜索代码），而不是继续调温度。

## 6. 复现步骤

```bash
# --- 测试（22 个，含 3 组逐位一致校验） ---
npm test

# --- 单文件版 ---
npm run build:singlefile          # -> dist/offline-card-hub-standalone.html (4.0MB)

# --- 四档标定 ---
node scripts/calibrate.mjs --verify --games 400 --concurrency 12 --shards 4

# --- 对外部规则 agent（需要 Python + rlcard + torch） ---
python tools/danzero/batch.py --matches 32 --shards 4 --concurrency 12

# --- 逐决策 A/B（移植等价性） ---
python tools/danzero/fidelity_check.py --deals 6 --seed 5
```

权重与黄金样本的重新生成见 README「重新生成权重与黄金样本」。

## 7. 发现并修复的三个真问题

| # | 问题 | 影响面 | 修复 |
|---|---|---|---|
| 1 | `build-singlefile.mjs` 用 `'\n<script>\n(() => {'` 匹配 hub 脚本，但 `index.html` 在 Windows 上是 CRLF | **单文件版构建完全失败**（此前一直没跑过） | 改成正则 `\r?\n` 匹配，并按文件原换行风格注入 |
| 2 | `bridge.mjs` 跨局不重置观察者（Python 驱动层） | 外部对照结果全部失真（第 2 局起特征错位）。**游戏本身不受影响**（`startRound()` 每局清空 `dzObservers`） | bridge 支持按座位重置；`JsDanzeroAgent.reset()` 跟进 |
| 3 | 参考实现的动作生成依赖 `set()` 迭代顺序 | 同一 seed 不可复现，黄金样本每次不同 | 固定 `PYTHONHASHSEED=0` 并在文档中标注 |

## 8. 依赖与许可

- **DanZero**：论文 *DanZero: Mastering GuanDan Game with Reinforcement Learning*（arXiv:2210.17087）
- 权重与参考实现：<https://github.com/Choysang/rlcard-guandan>（MIT），仅使用 `guandan_rlcard/baselines/danzero/` 下的模型与算法行为
- `submit-paper/Danzero_plus`（无许可证）**未使用**
- `shared/guandan-actions.js`、`shared/danzero-encoder.js` 是对上述 MIT 代码的移植，注释中标明了每一处行为差异的由来
- 运行时零第三方依赖；`tools/danzero/*.py` 仅在重新生成权重/样本/外部对照时需要 `numpy`、`rlcard`、`torch`

## 9. 真机自测清单（本轮无浏览器环境，以下未验证）

| # | 检查项 | 期望 |
|---|---|---|
| 1 | 开局后 AI 是否正常出牌/过牌 | 正常，首次出手略慢（权重解码 20–40ms） |
| 2 | 控制台是否出现 `[DanZero] ...` 报错 | **不应出现**；若出现说明回退到了规则 AI |
| 3 | 出牌后刷新页面 → 自动存档恢复 | AI 继续正常（`dzTrace`/`dzObservers` 已随存档往返） |
| 4 | 点一次「悔牌」再出牌 | 正常，AI 不会因为历史错位而乱出 |
| 5 | 三个存档位保存/读取 | 正常 |
| 6 | 单文件版 `file://` 直开（`dist/offline-card-hub-standalone.html`，4.0MB） | 正常出牌，不请求网络 |
| 7 | 手机端「领出 + 手里有逢人配」的那一手 | 可能 1 秒级卡顿（最坏 1213 个合法动作），属已知 |
| 8 | PWA 更新 | `CACHE_NAME` 已升到 v12，**需要完全关闭页面再打开**（或强制刷新）才会拿到新 AI |
| 9 | 设置页四档切换 | 名称不变、下方有「对大师胜率」说明；切档后立即生效 |
