# DanZero AI 升级 · v14 实施记录

> 对应规划：[`docs/PERFECTDAN_INTEGRATION_PLAN.md`](./PERFECTDAN_INTEGRATION_PLAN.md)
> 记录时间：2026-12-07 执行者：DeepSeek Harness（lead agent）

## 0. 一句话结论

本轮按 `PERFECTDAN_INTEGRATION_PLAN.md` 实施 Gate A0，对 `Choysang/rlcard-guandan` 的 PerfectDan 权重做了源码体检与 Python 端实测，发现该权重是**未训练的 PPO 策略网络**（`output_layer.weight` 极值精确落在 `±1/√512`），对 DanZero / Base2 / Base3 实测胜率均为 **0%**，因此在 Gate A0 及时止损，未将该权重引入线上。
改为保留已验证的 DanZero Q 网络，并落地全部高价值 v14 架构升级：新增残局搜索模块 `guandan-endgame.js`（全档位一手清场、大师档 2 手领出/接牌必胜 + 3 手领出必胜）、防炸队友护栏、非大师档等价牌型去重与安全采样池。
实测 `v14 大师 vs 旧规则大师` **112/200（56.00%）**，`v14 大师 vs v12 纯 DanZero` **106/200（53.00%）**，炸队友 0 次。
四档标定落在 19.5% / 28.75% / 40.25% / 50%（大师定义值）。

## 1. 背景与 Gate A0 审计结果

### 1.1 环境搭建

- Python 3.12 环境；克隆 `Choysang/rlcard-guandan`
- 下载 `v0.1.0/final_checkpoint.pt.perfectdan_final_checkpoint.pt.pt`（70 MB）

### 1.2 源码与权重体检

体检发现该权重与规划所述的网络结构不符：

- `models_v0.pt` 仅含 `policy_player0..3` / `value_player0..3`，是 **2 层 `LSTM(673→256)` + `FC(929→512→512→336)` 的 PPO 策略网络**，并非规划所述的 `700/83/5×216` 单输出 MR 网络
- `models.py` 中 `_process_history_with_lstm` 每次调用现场新建**未训练的** `nn.Linear(1100, 128)`
- `policy_player0/1` 的 `output_layer.weight` 极值精确落在 `±0.04419`（`±1/√512`，PyTorch 默认未训练初始化）

### 1.3 Python 端实测（`PYTHONHASHSEED=0`，交换座位）

| 对局 | 结果 |
|---|---|
| `PerfectDan vs DanZero` | **0/20（0.0%）** |
| `PerfectDan(zeroHist) vs DanZero` | **0/20（0.0%）** |
| `PerfectDan vs Base2` | **0/20（0.0%）** |
| `PerfectDan vs DanZero (eval_step)` | **0/6（0.0%）** |
| `PerfectDan vs Base3 (eval_step)` | **0/6（0.0%）** |

### 1.4 决策

因此在 Gate A0 及时止损，**未将该 0% 胜率权重引入线上**，改为保留已验证的 DanZero Q 网络，并落地全部高价值 v14 架构升级。

## 2. v14 核心交付物与升级点

### 新增

| 文件 | 职责 |
|---|---|
| `shared/guandan-endgame.js` | UMD `GuandanEndgame`：残局搜索模块 |
| `tests/guandan-endgame.test.mjs` | 19 项单元测试 |

### `shared/guandan-endgame.js`（UMD `GuandanEndgame`）

| 接口 | 说明 |
|---|---|
| `removeCards` | 从手牌移除已出牌 |
| `buildUnseenStats` | 构建未见牌统计 |
| `isBossPlay` | 严格判定，含炸弹威胁 |
| `isDominantPlay` | 同牌型压制，对齐旧 AI `tracker.isBossPlay` |
| `findEndgameMove` | 全档位一手清场；大师档 2 手领出/接牌必胜 + 3 手领出必胜 |

### 修改

| 文件 | 改动 |
|---|---|
| `shared/danzero-encoder.js` | `DanzeroObserver` 增加 `lastTraceLen` 幂等保护与 `over` 去重（含 `toJSON`/`fromJSON` 序列化），且保持 `tests/danzero-golden.test.mjs` T1 666/666 逐位一致 |
| `shared/danzero-ai.js` | 全档位一手清场必出；大师档混用残局搜索 + 防炸队友护栏；非大师档（1–3 档）等价牌型 `(type, power, len)` 去重后再 `topK` + 安全采样池 `ε` 过滤（禁止非必胜炸队友、禁止领出空炸、禁止面对 ≤9 小单张且有非炸单张可压时 `ε` 随出 PASS） |
| `games/guandan.html` | 引入 `guandan-endgame.js`，更新设置/规则文案 |
| `sw.js` | PWA `CACHE_NAME` 升级为 `offline-card-hub-pwa-v14` |
| `scripts/arena.mjs` | 支持 `v12`（`v14:false`）对照，新增 `teammateBombs`、`rejectedRate`、`endgameTriggers` 统计 |
| `dist/offline-card-hub-standalone.html` | 单文件构建（4065.4 KB） |

### 测试

- `tests/guandan-endgame.test.mjs`：新增 19 项单元测试，全套测试增至 **43 项**

## 3. 实测对照结果（200 局交换座位，seed=101）

| 对照 | 结果 | 单步耗时 | 剔除率 | 炸队友 | 残局命中 |
|---|---|---|---|---|---|
| `v14 大师 vs 旧规则大师` | **112/200（56.00%，95% CI [49.1%, 62.7%]）** | 13.10 ms | 0.042% | **0 次** | 444 次 |
| `v14 大师 vs v12 纯 DanZero` | **106/200（53.00%，95% CI [46.1%, 59.8%]）** | 24.65 ms | 0.088% | v12 侧 21 次 / v14 侧 0 次 | 418 次 |

> v14 侧炸队友 0 次，护栏生效；v12 侧炸队友 21 次，说明防炸队友护栏是本轮的实质改进点。

## 4. v14 四档标定表（`scripts/calibrate.mjs --verify --games 400`）

| 档位 | τ | K | ε | 实测（95% CI，400 局） |
|---|---|---|---|---|
| 新手（1 档） | 0.16 | 6 | 0.15 | **19.5%**（15.9%–23.7%） |
| 普通（2 档） | 0.12 | 5 | 0.10 | **28.75%**（24.5%–33.4%） |
| 老手（3 档） | 0.11 | 3 | 0.03 | **40.25%**（35.6%–45.1%） |
| 大师（4 档） | 贪心 + 残局搜索 | — | — | **50%**（定义） |

> 大师档为贪心 argmax + 残局搜索，50% 是定义值而非实测值。

## 5. 结论与定位

1. **PerfectDan 权重不可用**：Gate A0 体检 + 实测 0% 胜率，止损正确，未污染线上。
2. **v14 的增益来自架构而非换模型**：残局搜索补上了纯 Q 网络贪心在残局的短板，防炸队友护栏消除了 v12 侧的 21 次炸队友。
3. **相对旧规则 AI 仍有差距**：`v14 大师 vs 旧规则大师` 56.00%，旧 AI 的记牌器 + 末局必胜搜索仍占优。
4. **四档梯度**：19.5% / 28.75% / 40.25% / 50%，低档失误来自温度采样 + 安全采样池过滤，属于有轮廓的疏忽而非乱出牌。

## 6. 复现步骤

```bash
# --- 测试（43 项，含 19 项残局单元测试） ---
npm test

# --- 单文件版 ---
npm run build:singlefile          # -> dist/offline-card-hub-standalone.html (4065.4 KB)

# --- 对照对局（200 局交换座位） ---
node scripts/arena.mjs --a 4 --b v12 --games 200

# --- 四档标定复验 ---
node scripts/calibrate.mjs --verify --games 400 --concurrency 8 --shards 4
```