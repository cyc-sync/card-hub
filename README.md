# 离线牌馆 · 掼蛋 & 双升 80分

零外部依赖的纯前端离线 PWA 牌馆，一次添加到主屏幕即可在无网/飞行模式下畅玩 **离线掼蛋** 与 **离线双升（80分）**，内置四档独立可调 AI、纯 Web Audio 合成音效、记牌器、本地统一存档备份，以及**同 WiFi 局域网双人队友 WebRTC 直连**（无需服务器、断网也能连）。

## 目录结构

```text
card-hub/
├── index.html                  # 离线牌馆外壳（懒加载游戏、PWA 更新、统一 JSON 备份/恢复）
├── manifest.json               # Web App Manifest（含 any / maskable 图标）
├── sw.js                       # Service Worker（同源 Cache-First + 安全校验防门户污染）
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
│   └── shuangsheng-engine.js   # 双升纯规则引擎（UMD：浏览器 + Node 测试共用）
├── scripts/
│   └── build-singlefile.mjs    # 单文件离线 HTML 打包脚本（输出到 dist/）
└── tests/
    └── rules.test.mjs          # 核心规则与边界条件单元测试
```

## 核心特性

### 离线掼蛋
- **完整规则**：竖排叠放理牌 / 横排切换、置左分组锁定、红桃级牌逢人配、进贡还贡与抗贡、接风、双下/单下/平局升级、打 A 决胜及可选「三不过 A 降回打 2」。
- **逢人配与边界支持**：支持三带二带对王（`777 + 小王小王/大王大王`），以及百搭多义牌型（如 `7788 + 双配` 在跟牌时自动按上家牌型识别为钢板或三连对）。
- **交互与辅助**：单步悔牌（`悔牌`）、上一轮出牌回看（`上轮`）、记牌器（含 `♥配` 剩余提示）、同花顺高亮与逢人配智能推荐。

### 离线双升（80分）
- **完整规则**：发牌亮主/反主（支持大花色级牌对反小花色对子）、扣底 8 张、甩牌验证（含失败强制出最小牌型）、拖拉机跟牌强制校验、主牌毙牌、末轮抠底加倍及可选「必打 5 / 10 / K」。
- **交互与辅助**：单步悔牌、上一轮出牌回看、庄家底牌偷看、记牌器（自动排除玩家坐庄扣底并动态显示当前副牌最大牌 `A`/`K`）。

### 同 WiFi 局域网双人队友联机
- **4 位房间号极速配对**：房主点击创建房间生成 4 位数字房间号，队友输入这 4 位数字即可秒连；配对后游戏数据全程通过 WebRTC DataChannel 在同 WiFi 局域网内 P2P 直连，与好友坐对家共同对抗两位 AI 对手（掼蛋与双升 80 分通用）。
- **彻底断外网兜底 & 存档隔离**：若处于无外网的纯内网/热点环境，可展开弹窗底部的离线手动/二维码配对（`CH1` / `CH2`）；联机对局期间不会覆盖本地单机自动存档，断线后自动切回单机 AI。

## 本地测试与单文件构建

需要 Node.js 20+（无需 `npm install` 任何第三方包）：

```bash
# 运行规则引擎单元测试
npm test

# 构建可 file:// 直开的单文件离线版 -> dist/offline-card-hub-standalone.html
npm run build:singlefile
```

## PWA 部署说明

将仓库根目录作为静态站点托管（如 GitHub Pages、Cloudflare Pages、Nginx），通过 HTTPS 访问即可触发 Service Worker 离线缓存。iOS Safari 点击「分享 → 添加到主屏幕」即可全屏离线游玩。
