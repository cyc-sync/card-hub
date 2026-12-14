# DanZero 接入掼蛋 AI 实施规划

> 目标：用开源的 DanZero 强化学习模型替换 `games/guandan.html` 里的规则型 AI。四个难度档全部基于 DanZero，用"对大师胜率"标定强弱（大师 = DanZero 贪心），不再用规则 if/else 分档。纯前端、离线可用（PWA + 单文件版）。
>
> 读者：负责实施的工程师/模型。请严格按阶段推进，每阶段的验收没通过不要进入下一阶段。

---

## 0. 背景与关键事实（已调研确认）

### 0.1 模型来源
- 仓库：https://github.com/Choysang/rlcard-guandan （MIT），目录 `guandan_rlcard/baselines/danzero/`
  - `q_network.ckpt`（5,368,401 字节）：**Python pickle，里面是 numpy 数组列表（TF 格式权重），不是 torch 文件**。用 `pickle.load` 即可读出，不需要 torch。
  - `model.py`：`MLPQNetwork(567)`，结构 = `567 → 512 → 512 → 512 → 512 → 512 → 1`，激活 **Tanh**（最后一层线性）。`load_tf_weights` 里 12 个数组依次是 `[W0,b0,W1,b1,...,W5,b5]`，TF kernel 形状为 `[in, out]`（torch 加载时做了 `.T`）。
  - `actor.py`：对 `x_batch`（每个合法动作一行，567 维）逐行算 Q，取 argmax。
  - `danzero_agent.py`：特征编码与历史跟踪（**必须逐行移植**），`danutil.py`：`card2num`、`card2array`。
- 原始论文：DanZero（arXiv:2210.17087）；原始代码仓库 submit-paper/Danzero_plus（无许可证）。README 中需注明出处与 rlcard-guandan 的 MIT 许可。
- 金山 DanKS **不提供权重**，不要用。

### 0.2 567 维特征（顺序固定，来自 `prepare()` 的 `np.hstack`）
| 段 | 维度 | 含义 |
|---|---|---|
| my_handcards | 54 | 自己手牌 `card2array` |
| universal_card_flag | 12 | `proc_universal(my_handcards, RANK[curRank])` |
| other_handcards | 54 | 其余三家未出的牌（从 2 张/种扣除自己初始手牌和他人已出的牌） |
| last_action | 54 | 最近一个"他人"动作；空历史 → 全 -1；最近为 PASS(`[-1]`) → 全 0 |
| last_teammate_action | 54 | 队友最后动作；无历史或队友已出完 → 全 -1 |
| down_played_cards | 54 | 下家 (pos+1) 打过的所有牌 |
| teammate_played_cards | 54 | 对家 (pos+2) |
| up_played_cards | 54 | 上家 (pos+3) |
| down_num_cards_left | 28 | one-hot(剩余张数 0..27) |
| teammate_num_cards_left | 28 | 同上 |
| up_num_cards_left | 28 | 同上 |
| self_rank | 13 | one-hot(本队级牌 idx，`rank_list[pos%2]`，0=2…12=A) |
| oppo_rank | 13 | one-hot(对方级牌 idx) |
| cur_rank | 13 | one-hot(当前打的级牌，`RANK[curRank]-1`) |
| my_action | 54 | 该候选动作的牌 `card2array`；PASS → 全 0 |
合计 567。`x_batch` 以 int8 进网络（值域 -1/0/1/2）。

### 0.3 编码细节（坑点，务必照抄）
- `CardToNum`：`'H2':0 … 'HA':12, 'S2':13 … 'SA':25, 'C2':26 … 'CA':38, 'D2':39 … 'DA':51, 'SB':52(小王), 'HR':53(大王)`。
- `card2array`：建 `[4,13]` 计数矩阵，`flatten('F')`（**列优先**）→ 下标 = `rankIdx*4 + suitIdx`（suit 顺序 H,S,C,D；rankIdx 0=2 … 12=A），再接 2 维王（小王、大王）。空列表 → 全 0；**恰好等于 `[-1]` → 全 -1**；列表里混有 -1 时跳过 -1。
- 历史里 PASS 记为 `[-1]`；`down/teammate/up_played_cards` 用 `reduce(+)` 把该玩家所有动作拼起来再 `card2array`——所以如果某家只有一个 PASS，拼出来恰好是 `[-1]`，整段变全 -1。这种诡异行为也要复刻。
- Agent **只在自己的回合**收到 message，并只从 `message['trace']` 末尾取 `left_players` 条记录更新历史；自己的动作不进 `action_seq`。有玩家出完后的插 `[-1]` 逻辑（`over` 列表）比较绕，按原文逐行移植。
- 对家双上（`over` 两人同队）或 `over>=3` 时原代码随机出牌——移植时改为照常 argmax 即可（不影响胜负）。
- 进贡/还贡不由模型决定（`tribute_act`/`back_act` 是规则），本项目继续用现有 `pickHighestTributeCard` / `pickAIReturnCard`。

### 0.4 本项目现状
- 引擎：`shared/guandan-engine.js`（UMD，浏览器挂 `GuandanEngine`，Node 可 `require`）。牌对象 `{id, rank:2..16, suit:'S'|'H'|'C'|'D'|'J'}`，15=小王，16=大王，逢人配 = 红桃级牌。
- 座位：`nextSeat(s)=(s+1)%4`，`partnerOf=(s+2)%4`，`teamOf=s%2`（0=我方 S+N），与 DanZero 的 pos+1=下家 一致。
- AI 入口：`guandan.html` 中 `scheduleNextTurn()`（约 L3955）同步调用 `decideAIMove(state, seat)`（约 L1679），返回 `{play, thought}`，play 是引擎的 play 对象（含 `cards,type,power,bombTier,len`）。
- 出牌/过牌：`executePlay`（约 L3743）、`executePass`（约 L3783）、接风逻辑在 `advanceTurn`（约 L3799）。新一局：`startRound()`（约 L3496）。存档：`autoSaveGame`（约 L2127）、撤销：`pushUndoSnapshot`（约 L2032），读档在 L2263/L2395 附近。
- 难度：`state.skills = {1,2,3}`（座位→1..4），设置界面 `[data-seat-skill]` 按钮、预设按钮 L4007-4010、名称 `SKILL_NAMES`（L1218）。
- 构建：`scripts/build-singlefile.mjs` 会把 `<script src="../shared/xxx.js">` 内联进单文件版——**所以权重必须是 .js 文件（全局变量），不能用 fetch 读 .bin**（file:// 下 fetch 会失败）。
- PWA：`sw.js` 的 `ASSETS` 列表与 `CACHE_NAME`（当前 v11）。
- 测试：`npm test` = `node --test tests/*.test.mjs`。**注意：本机 node 当前不在 PATH**，需先安装 Node.js LTS（如 `winget install OpenJS.NodeJS.LTS`）。Python 3.12 可用。

---

## 1. 目标架构

```
tools/danzero/            # Python，一次性离线工具（不进 PWA）
  export_weights.py       # ckpt → shared/danzero-weights.js (fp16 base64)
  dump_golden.py          # 跑 rlcard-guandan 对局，导出黄金样本 JSON
  requirements.txt
shared/
  danzero-weights.js      # 生成物：globalThis.DanzeroWeights = {...}
  danzero-net.js          # MLP 前向（Float32Array，UMD）
  guandan-actions.js      # 合法动作枚举（移植 rlcard-guandan，输出其格式）
  danzero-encoder.js      # DanzeroAgent 状态跟踪 + prepare() 移植（UMD）
  danzero-ai.js           # 对接层：游戏状态 → message → Q → 档位选择 → 引擎 play
tests/
  danzero-golden.test.mjs # 编码/网络/动作枚举 与 Python 逐位一致
  danzero-ai.test.mjs     # 对接层、合法性、性能
  fixtures/danzero/*.json # 黄金样本
scripts/
  arena.mjs               # 无界面模拟器 + 档位标定
```
所有 `shared/*.js` 采用与 `guandan-engine.js` 相同的 UMD 包裹，浏览器和 Node 共用。

---

## 2. 阶段 A：离线工具与黄金样本（Python）

1. `git clone https://github.com/Choysang/rlcard-guandan tools/danzero/vendor/rlcard-guandan`（把 `tools/danzero/vendor/` 加进 `.gitignore`）。`pip install -e` 安装；DanzeroAgent 依赖 torch，安装 CPU 版 torch（`pip install torch --index-url https://download.pytorch.org/whl/cpu`）。
2. `export_weights.py`：
   - `pickle.load` 读 ckpt，断言 12 个数组、形状为 `[567,512],[512],[512,512],[512],…,[512,1],[1]`。
   - 输出 `shared/danzero-weights.js`：
     ```js
     globalThis.DanzeroWeights = { version:'danzero-q-v1', dtype:'f16',
       layers:[{in:567,out:512},...,{in:512,out:1}], b64:'<所有 W(按 [in,out] 行主序) 与 b 依次拼接的 float16 小端字节>' };
     ```
   - 同时输出 fp32 版本到 `tools/danzero/out/weights_f32.bin` 供测试比对（不进 PWA）。
   - 预期 JS 文件大小 ≈ 3.6MB。
3. `dump_golden.py`：用 rlcard-guandan 的环境让 4 个 DanzeroAgent 自对弈 ≥ 30 局（固定随机种子，覆盖：有人出完后接风、有逢人配、炸弹、同花顺、打 A 局）。对**每一次** agent 决策记录：
   - `seat`、`msg`（`parse()` 产出的完整 message，含 `trace / actionList / handCards / num_cards_left / history / rank_list / play_team / curRank`）、
   - `x_batch`（int8 二维数组）、`q`（float32 数组）、`argmax`。
   - 写入 `tests/fixtures/danzero/game_XX.json`（每局一个文件；总体积过大就只保留 10 局入库，其余放 `tools/danzero/out/`）。
   - 实现方式：继承/包装 `DanzeroAgent`，在 `received_message → prepare → action.step` 处挂钩记录，不要改原仓库代码。

**验收 A**：权重 JS 生成成功；黄金样本 JSON 可被 Node 读取；样本中至少包含 1 次接风、1 次有人出完后的决策。

---

## 3. 阶段 B：JS 端移植与逐位一致

### B1 `danzero-net.js`
- 解码 base64 → `Uint16Array` → fp16 转 fp32 → 每层 `Float32Array`。
- `forwardBatch(stateVec513, actionVecs54[], out)`：**优化**——第一层把输入拆成"状态部分(前 513 维，所有动作共享)"和"动作部分(末 54 维)"：先算一次 `h0 = state·W0[0:513] + b0`，每个动作再加 `a·W0[513:567]`（a 稀疏，只加非零行），然后 tanh；后 4 个 512×512 层 + 输出层按动作逐个算。
- 导出 `{ loadWeights(obj), scoreActions(x_state, actionList54) → Float32Array q }`。

### B2 `danzero-encoder.js`
- 逐行移植 `card2num / card2array / proc_universal / _get_one_hot_array / DanzeroAgent.reset / received_message 的历史更新部分 / prepare`。
- 提供 `class DanzeroObserver { constructor(seat); observe(msg); encode(msg) → {state513: Int8Array, actions54: Int8Array[]} }`。
- 测试 T1：对每个黄金局、每个座位，按顺序把该座位的 msg 喂给 `observe+encode`，结果必须与 `x_batch` **逐元素完全相等**。

### B3 `guandan-actions.js`
- 移植 rlcard-guandan 的合法动作生成（看 `guandan_rlcard/game/player.py`、`judger.py`、`action_compare.py`、`card_utils.py`），输出与 Python `actionList` 相同格式：`[type, rank, cards[]]`，PASS 为 `['PASS','PASS','PASS']`。
- 输入：手牌字符串数组、级牌字符、当前需压的 `greaterAction`（或空表示领出）。
- 测试 T3：每个黄金决策点，JS 生成的动作集合与 `msg.actionList` 作为**多重集合相等**（按 `type + 排序后的 cards` 比较；顺序可不同）。

### B4 网络一致性
- 测试 T2：fp32 权重下 JS 的 q 与黄金 `q` 最大绝对误差 < 1e-4；fp16 权重下 argmax 一致率 ≥ 99%（若低于 99%，改为发布 fp32 权重，约 7.1MB，并在文档注明）。

**验收 B**：T1/T2/T3 全绿（`npm test`）。

---

## 4. 阶段 C：对接本游戏（`danzero-ai.js` + `guandan.html`）

### C1 牌面映射
- 本项目 → DanZero 字符串：suit 字母不变（S/H/C/D）；rank 2-9 → '2'-'9'，10→'T'，11→'J'，12→'Q'，13→'K'，14→'A'；小王(15) → `'SB'`，大王(16) → `'HR'`。
- 反向：从 AI 选中动作的牌字符串，在该座位手牌中按 `suit+rank` 依次挑出具体牌对象（两副牌可能有重复，挑未被选过的 id）。
- 级牌：`state.levelRank`（2..14）→ curRank 字符；`rank_list = [state.ourLevel-2, state.oppLevel-2]`（team0=座位0/2）；`play_team = state.defendingTeam`。核对 `defendingTeam` 的含义与 `levelRank` 计算（L3499）一致。

### C2 对局轨迹 `state.dzTrace`
- 每局开始（`startRound` 完成进贡/还贡、即将进入 PLAYING 时）置 `state.dzTrace = []`。
- `executePlay` 末尾 push `[seat, [typeStr, rankStr, cardStrs]]`；`executePass` push `[seat, ['PASS','PASS','PASS']]`。typeStr 映射：SINGLE→Single, PAIR→Pair, TRIPLE→Trips, FULLHOUSE→ThreeWithTwo, STRAIGHT→Straight, TUBE→ThreePair, PLATE→TwoTrips, BOMB→Bomb, STRAIGHT_FLUSH→StraightFlush, TIANWANG→Bomb（rank 'JOKER'）。编码器只用 cards 和是否 PASS，但仍保持格式正确。
- **必须**把 `dzTrace` 纳入 `autoSaveGame`、`pushUndoSnapshot`、读档（L2263、L2395 一带）与撤销恢复，否则读档后模型历史错乱。旧存档没有该字段 → 置空数组（模型会少一些历史信息，但不崩）。
- 用户对比 rlcard 的 trace 语义（`round.py: update_public`）确认接风时 trace 的记录方式与本项目一致；若不一致，在 `danzero-ai.js` 里做转换，**不要改游戏规则**。

### C3 无状态决策（便于存档/撤销）
`decideDanzeroMove(gameState, seat, tierCfg, rng)`：
1. 新建 `DanzeroObserver(seat)`；遍历 `dzTrace`，在每个"轮到 seat 行动"的历史时刻（即 trace 中 seat 的每条记录之前的前缀）构造当时的 msg 并 `observe`（只更新历史，不推理）。当时的 `handCards` = 当前手牌 + seat 之后打出的所有牌；`num_cards_left` = 27 − 各家到该时刻已出张数；`history[i].remain` 同理。
2. 用当前前缀构造最终 msg，`guandan-actions.js` 生成合法动作；只有 1 个动作时直接返回。
3. 编码 → `scoreActions` → q。
4. **合法性双保险**：把每个候选映射回本引擎牌对象，用 `analyzeAllPlays/analyzePlay(cards, levelRank, preferredType)` + `canBeat` 校验；不合法的候选剔除（并在开发模式 console.warn 计数）。PASS 在必须领出时不合法。
5. 按档位策略（第 5 节）从剩余候选中选一个；返回 `{ play: enginePlay|null, thought, debug:{q, chosenIdx} }`。
6. 若任何步骤抛异常或权重未加载 → 回退到旧的 `decideAIMove`（保留旧函数仅作兜底，console.error 一次）。

### C4 气泡文字（thought）
不再依赖规则判断，按结果生成：炸弹/同花顺/天王炸沿用现有文案；PASS 且队友领牌 → "让你走"；剩余 ≤3 张 → "报牌！剩N张"；大师档在 `max q` 很高时（> 某阈值，如 2.0）可显示"稳了"。保持简单。

### C5 接入 `guandan.html`
- 在 `guandan-engine.js` 之后按顺序加：`danzero-weights.js`、`danzero-net.js`、`guandan-actions.js`、`danzero-encoder.js`、`danzero-ai.js` 的 `<script src="../shared/...">`（单文件构建会自动内联）。
- `scheduleNextTurn()` 中把 `decideAIMove(state, seat)` 换成 `decideDanzeroMove(...)`。权重解码在页面加载后懒执行一次并缓存（首次 AI 回合前完成）。
- 性能：同步执行；若实测单步 p95 > 400ms（手机），改为内联 Blob Web Worker（`new Worker(URL.createObjectURL(new Blob([...])))`，保证 file:// 可用），并把 `scheduleNextTurn` 改为异步回调，注意期间 `state.turn/phase` 变化的竞态检查（参照现有 setTimeout 回调里的判断）。
- `sw.js`：ASSETS 加入 5 个新文件，`CACHE_NAME` 升到 `v12`。

**验收 C**：手动开一局 4 个 AI 自动打完（可在控制台临时把座位 0 也交给 AI 或用 arena 验证）；读档/撤销后继续正常；单文件版 `npm run build:singlefile` 产物可在 file:// 打开并正常出牌。

---

## 5. 阶段 D：胜率型分档

### D1 选择策略
全部基于同一个 Q 网络，差别只在"选哪个动作"：
- **大师**：argmax q（无随机）。
- **其他档**：`p_i ∝ exp((q_i − max q)/τ)`，只在 q 最高的前 K 个里采样；另以概率 ε 在前 K 个里均匀随机（模拟失误）。参数 `{τ, K, ε}` 由标定得出。
- 使用可注入的 `rng`（arena 用种子 RNG，游戏里用 `Math.random`）。

### D2 标定目标（"对大师胜率"）
在 arena 中，挑战队两人用目标档、对手两人用大师，交换座位，统计**单局胜率**（头游所在队获胜）：
| 档位 | 目标对大师胜率 | 参考初值 |
|---|---|---|
| 新手 | 15% ± 3% | τ=1.0, K=8, ε=0.25 |
| 普通 | 30% ± 3% | τ=0.5, K=5, ε=0.10 |
| 老手 | 42% ± 3% | τ=0.2, K=3, ε=0.03 |
| 大师 | 50%（定义） | 贪心 |
用二分/网格搜索调 τ（先固定 K、ε），每个候选点 ≥ 2000 局。最终参数写进 `danzero-ai.js` 的 `DANZERO_TIERS` 常量，并在注释里记录标定日期与实测胜率和置信区间。

### D3 `scripts/arena.mjs`
- 无界面模拟器：用 `guandan-engine.js` 发牌（种子 RNG）、出牌循环（含接风、双上结束、出完顺序），**不含进贡**（可选开关）。规则必须与 `guandan.html` 的 `advanceTurn/checkRoundOver` 一致——直接对照搬逻辑。
- 支持 `--a tier --b tier --games N --seed S`，输出胜率、95% 置信区间、平均每步耗时、非法候选剔除次数。
- 额外跑一次：旧规则大师 vs DanZero 大师（预期 DanZero 胜率 ≥ 70%），作为接入成功的证据。

### D4 界面
- 难度值 1..4 保持不变（兼容存档），名称仍为 新手/普通/老手/大师，按钮下方小字显示"对大师胜率≈15%/30%/42%/—"。
- 更新规则说明弹窗（L1179 一带）中 AI 介绍：说明基于 DanZero 强化学习模型（注明论文与开源出处），分档方式为胜率标定。
- 预设按钮（L4007-4010）语义不变。

**验收 D**：标定结果落在目标区间；四档胜率单调；DanZero 大师对旧规则大师 ≥ 70%。

---

## 6. 阶段 E：收尾
- `README.md`：新增"AI 说明"与第三方声明（DanZero 论文 arXiv:2210.17087；权重来自 Choysang/rlcard-guandan，MIT；原始代码 submit-paper/Danzero_plus）。说明如何重新生成权重和黄金样本。
- 删除不再需要的规则分档代码？**不删**：`decideAIMove` 保留为兜底，但在文件中标注 "fallback only"。
- `npm test` 全绿；单文件版体积记录在 README。

---

## 7. 已知风险与应对
| 风险 | 应对 |
|---|---|
| 规则差异（rlcard vs 本引擎：顺子 A 高低、钢板/连对 A 处理、炸弹大小、逢人配用法） | C3 第 4 步双保险校验；arena 统计剔除次数，若 >1% 决策受影响需逐类排查 |
| trace/接风语义不一致导致特征偏差 | 黄金样本覆盖接风；对接层做转换；以 T1 逐位一致为准 |
| fp16 精度改变决策 | T2 一致率门槛，不达标改 fp32 |
| 合法动作很多时（逢人配+领出）推理慢 | 第一层拆分优化；必要时 Worker |
| 存档/撤销丢失 dzTrace | C2 明确列出所有需改的位置，并写单测覆盖"存档→读档→决策一致" |
| 许可 | 仅用 MIT 的 rlcard-guandan 副本并注明出处 |
| 本机无 node | 先装 Node.js LTS |

## 8. 需要停下来问用户的情况
- 黄金样本 T1/T3 无法做到逐位一致且原因是 Python 端行为本身不确定。
- 规则差异导致 >1% 决策需要剔除，且需要改游戏规则才能对齐。
- 单步耗时在手机上 >1s 且 Worker 也无法解决。
- fp32 权重导致离线包体积超过用户可接受范围（需确认）。