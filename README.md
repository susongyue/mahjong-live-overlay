# 日麻直播记谱系统

[![test](https://github.com/susongyue/mahjong-live-overlay/actions/workflows/test.yml/badge.svg)](https://github.com/susongyue/mahjong-live-overlay/actions/workflows/test.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-E0B353.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-5BCFC5.svg)](https://nodejs.org/)

面向日麻（立直麻将）直播的**记谱控制台 + OBS 图文层**。控制台负责录入局面与和了信息，图文层按 M 联盟转播风格渲染选手卡、点棒与和了演出，两者通过 SSE 实时同步。

- **零第三方依赖**：只用 Node.js 内置模块，不需要 `npm install`
- **单机运行**：数据全部写在本地 `data/`，不联网、不上传
- **开播即用**：OBS 加一个浏览器源即可，1920×1080 设计、等比缩放

![控制台](docs/images/panel.png)

![图文层](docs/images/overlay.png)

---

## 目录

- [项目简介](#项目简介)
- [功能说明](#功能说明)
- [目录结构](#目录结构)
- [安装与使用](#安装与使用)
- [配置项说明](#配置项说明)
- [常见问题](#常见问题)
- [开发说明](#开发说明)
- [文档索引](#文档索引)
- [许可证](#许可证)

---

## 项目简介

日麻直播里，「和了播报」需要同时兼顾两件事：**算对**（番、符、场供、供托、亲家轮转）和**播得清楚**（观众一眼看懂谁和了什么、每家扣多少）。多数方案要么让人在 OBS 里手改文字，要么依赖一整套商业记分软件。

本项目把这两件事拆成两个页面：

| 页面 | 给谁看 | 职责 |
| --- | --- | --- |
| `panel.html` 控制台 | 主播 / 记谱 | 录入四家资料、局面、宝牌、和了役种与符数，实时预览点数 |
| `overlay.html` 图文层 | 观众（OBS 浏览器源） | 渲染选手卡、点棒变化、听牌、和了演出与结算 |

两端不轮询、不刷新：控制台任何改动经 SSE 推送到图文层，OBS 里立刻可见。所有状态存在一个 JSON 文件里，关掉服务不丢，复制 `data/` 即可迁移。

**它不是什么**：不是在线对战平台，不含牌谱解析、不含 AI 打牌、不支持多人协作（同一时间建议只开一个控制台）。

---

## 功能说明

| 模块 | 说明 |
| --- | --- |
| 选手卡片 | 头像、姓名、队伍、队色、点棒数、立直状态、亲家标识；卡片上方听牌行；换人 / 套用阵容一步到位 |
| 场况 | 场风、局数、本场、供托；下一局自动轮转亲家，连庄累加本场 |
| 宝牌 | 最多 5 张指示牌，翻牌动画；指示牌与和了牌共用「每种 4 张」上限，赤 5 计入本位 5 |
| 和了计算 | 役种 / 符数 / 宝牌 / 里宝 / 赤宝 / 修正，实时算点预览，发布前即可核对 |
| 役种引擎 | 结构互斥（4 面子 + 1 雀头求解）、包含关系（二杯口 ⊃ 一杯口、双立直 ⊃ 立直）、时点规则（一发 × 岭上、一发 × 河底、抢杠 × 河底）、升格提示（三张三元牌 = 大三元、门清对对和 + 三暗刻 = 四暗刻） |
| 食下与门清 | 门清开关一键切换；6 种食下役自动减番，门清役自动移除 |
| 听牌行 | 保存后显示在卡片上方，竖排「听牌」+ 小牌，放不下折成「+N」；和了 / 清屏 / 下一局自动清空 |
| 结算 | 发布和了 / 流局；供托归和了者，本场自动累加；**默认 5 秒后自动清屏**（时长可调） |
| 图文层 | 和了演出（逐家揭示、点数滚动）、队色渐变、点棒变动提示；空格临时隐藏结算 |
| 撤销 | 80 步，一步 = 一次完整操作；撤销后提示撤销了什么 |
| 选手库 | 选手、阵容、场况预设，存于 `data/roster.json`，重启不丢 |

算点口径按 **M 联盟**：切上 100 点、满贯截断、通常役上限三倍满（不采用累计役满）；单个役满按 1 倍计，不同役满可复合累加。

---

## 目录结构

```
zhibo/
├─ server.js                 # 服务入口：HTTP 路由、SSE 推送、状态与选手库读写、图片上传
├─ start.bat                 # Windows 启动脚本（桌面快捷方式指向它）
├─ package.json              # npm start / npm test、仓库与 Node 版本信息
├─ README.md                 # 本文档
├─ CONTRIBUTING.md           # 贡献指南
├─ CODE_OF_CONDUCT.md        # 社区行为准则
├─ SECURITY.md               # 安全策略与私密漏洞报告
├─ CHANGELOG.md              # 版本记录
├─ LICENSE                   # MIT 许可证
├─ .github/                  # Issue / PR 模板与 CI
├─ docs/
│  ├─ USAGE.md               # 使用事项与注意事项清单
│  ├─ OPEN-SOURCE.md         # 维护者发布与合规清单
│  └─ images/                # README 截图
├─ src/
│  └─ scoring.js             # 算点核心：番/符 → 基本点、满贯判定、各家支付
├─ test/
│  └─ security-smoke.test.js # 安全边界与核心接口回归
├─ data/                     # 运行时数据（可整体备份 / 迁移，不入库）
│  ├─ state.json             # 当前对局状态（局面、四家点数、宝牌、和了结果）
│  ├─ roster.json            # 选手库、阵容、场况预设
│  └─ uploads/               # 上传的头像与队徽（HTTP 路径为 /uploads/…）
└─ public/                   # 前端静态资源（HTTP 根目录）
   ├─ panel.html             # 控制台（记谱端，自己用）
   ├─ overlay.html           # 图文层（OBS 浏览器源，观众看）
   ├─ css/theme.css          # 控制台主题变量与视觉令牌
   ├─ circle-mask/index.html # 绿幕 / 圆角遮罩素材生成小工具
   ├─ js/
   │  ├─ yaku-shape.js       # 役种结构引擎：牌型互斥、包含、时点与升格规则
   │  └─ tile-count.js       # 牌张计数：每种 4 张上限，指示牌与和了牌合并统计
   └─ assets/
      ├─ favicon.svg         # 站点图标
      ├─ tiles/              # 麻将牌 PNG（万/筒/索/字 + 赤宝）与 back.png 牌背
      └─ sticks/             # 点棒素材（当前以数值 + 色条呈现，此目录为预留）
```

### 文件职责速查

| 文件 | 职责 | 改动后是否需重启 |
| --- | --- | --- |
| `public/` 下的页面、脚本、样式与素材 | 界面与素材 | 否，刷新页面即可（HTML 不缓存，素材走 ETag 协商缓存） |
| `test/security-smoke.test.js` | 安全回归 | 否，`npm test` 使用临时数据目录 |
| `server.js` | 路由、状态机、上传 | 是 |
| `src/scoring.js` | 算点 | 是（`require` 缓存） |
| `public/js/tile-count.js` | 牌张计数（前后端共用） | 是（服务端 `require` 缓存） |
| `data/state.json`、`data/roster.json` | 对局状态 / 选手库 | 否，启动时读取、运行中由接口写入 |

---

## 安装与使用

### 1. 环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Windows 10 / 11（`start.bat` 面向 Windows；macOS / Linux 直接 `node server.js` 同样可用） |
| Node.js | **≥ 18**（推荐 20 / 22 LTS），验证：`node -v` |
| 依赖包 | **无**，不需要 `npm install` |
| 浏览器 | Chrome / Edge 等 Chromium 内核（OBS 浏览器源内置 CEF，同样适用） |
| 端口 | 默认 `7788`，可用环境变量 `PORT` 覆盖 |
| 监听地址 | 默认 `127.0.0.1`（仅本机），可用 `HOST` 覆盖 |
| 屏幕 | 控制台建议 ≥ 1600×900；图文层按 1920×1080 设计 |

### 2. 获取与启动

```bash
git clone https://github.com/susongyue/mahjong-live-overlay.git zhibo
cd zhibo
node server.js
```

三种启动方式，任选其一：

1. **命令行**：`node server.js`（或 `npm start`，不会安装任何依赖）
2. **项目内脚本**：双击 `start.bat`
3. **桌面启动器**：把 `start.bat` 发送到桌面快捷方式，或自建一个只有一行 `call D:\path\to\start.bat` 的 `.bat`

启动成功会打印地址，窗口**关闭即停止服务**。

### 3. 访问地址

| 用途 | 地址 |
| --- | --- |
| 控制台（记谱） | <http://localhost:7788/panel> |
| 图文层（OBS 源） | <http://localhost:7788/overlay> |
| 图文层预览（带演示背景） | <http://localhost:7788/overlay?demo=1> |

### 4. OBS 配置

1. 来源 → 添加 → **浏览器**
2. URL 填 `http://localhost:7788/overlay`
3. 宽 `1920`、高 `1080`（其他分辨率等比缩放即可，图文层会自适应）
4. 勾选「关闭源时关闭页面」
5. 先启动服务再开播——服务未运行时该源是空白的

### 5. 五分钟上手

1. 打开控制台 → 在「选手」区填姓名、队伍，点头像上传、点左侧色条选队色（可存入选手库复用）
2. 「局面」区设置场风、局数、本场、供托；「牌面输出」区点选宝牌指示牌
3. 选手卡片上的「听牌」按钮 → 选牌 → 保存，卡片上方才出现听牌行
4. 和了时：选胜者 → 自摸/荣和 → 点役种（冲突项自动置灰并说明原因）→ 核对符数与点数 → **发布和了**
5. 图文层播放和了演出，5 秒后自动清屏；流局点「发布流局」
6. 发布结算后自动进入下一手；「下一局」和「连庄」用于没有发布结算时手动切换场况。误操作用 `Ctrl+Z`。

逐项的操作细节、易错点与恢复方式见 **[docs/USAGE.md](docs/USAGE.md)**。

---

## 配置项说明

| 配置 | 位置 | 默认 | 说明 |
| --- | --- | --- | --- |
| `PORT` | 环境变量 | `7788` | 服务端口。`PORT=7799 node server.js`；Windows 命令行 `set PORT=7799 && node server.js` |
| `HOST` | 环境变量 | `127.0.0.1` | 后端监听地址。非回环监听要求配置允许主机，本身不开放控制台 |
| `ALLOWED_HOSTS` | 环境变量 | 空 | 逗号分隔的主机或 `主机:端口`，用于非本机图文层；只做地址校验，不授予控制台权限 |
| `PANEL_ORIGIN` | 环境变量 | 空 | 控制台对浏览器公开的唯一 HTTPS 源，如 `https://panel.example.test:8443`；配置后关闭本机直连的控制台免密入口 |
| `PANEL_PASSWORD` | 环境变量 | 空 | 远程控制台密码，32–128 个 URL 安全字符；登录用户名固定为 `panel` |
| `TRUSTED_PROXY_IPS` | 环境变量 | `127.0.0.1,::1` | 后端看到的反向代理 TCP 对端地址，逗号分隔的精确 IP，不支持网段或通配符 |
| `DATA_DIR` | 环境变量 | `./data` | 运行时数据目录，可指向独立磁盘或测试临时目录 |
| 自动清屏时长 | 控制台右上角「自动清屏」 | `5 秒` | 结算后自动清屏；可选 关 / 3 / 5 / 8 / 10 / 15 秒。存于 `state.autoClear`（毫秒，`0` = 关） |
| 自动清屏默认值 | `server.js` → `AUTO_CLEAR_MS` | `5000` | 首次启动或状态文件缺该字段时使用 |
| 撤销深度 | `server.js` → `history.length > 80` | `80 步` | 超出后丢弃最旧的一步 |
| 宝牌上限 | `server.js` → `doras.length >= 5` | `5 张` | 与和了牌合并统计「每种牌 4 张」 |
| 听牌上限 | `server.js` → `slice(0, 34)` | `34 种` | 即全牌种数 |
| 数据目录 | `server.js` → `DATA` / `UPLOADS` | `./data` | 状态、选手库、上传图片；整体复制即可迁移 |
| 队色预设 | `public/panel.html` → `SWATCH` | 12 色 | 色板中可选的预设颜色 |
| 图文层参数 | URL 查询串 | — | `?demo=1` 加演示背景；`?static=1` 关闭全部动画（截图 / 低配机用） |
| 算点口径 | `src/scoring.js` | M 联盟 | 切上 100、满贯截断、上限三倍满；改这里会影响全部结算 |

> `data/` 内的文件由服务运行时写入，**不要在服务运行时手工编辑**，确需修改请先用 `Ctrl+C` 停服。

### 远程控制台与 HTTPS 代理

- 同机使用不配置任何远程选项。启用远程控制台时，保留后端回环监听（同机代理）；设置 `PANEL_ORIGIN` 为浏览器看到的 HTTPS 源，以及 `PANEL_PASSWORD` 为随机密码。可用 `node -p "require('node:crypto').randomBytes(32).toString('base64url')"` 本机生成，勿把结果放入源码、命令历史或访问日志。
- 在 HTTPS 代理上终止 TLS。向后端保留与 `PANEL_ORIGIN` 匹配的 `Host`（非默认端口须保留），**覆盖** `X-Forwarded-Proto` 为实际协议，并转发 `Authorization`。代理关闭 `/events` 的响应缓冲，空闲超时长于 15 秒；不能缓存控制台页面或事件流。后端不采用 `X-Forwarded-Host`、`X-Forwarded-For` 判断授权。
- 若代理与后端分开运行，配置 `TRUSTED_PROXY_IPS` 为实际代理对端，使用防火墙或隔离网络禁止外部直连后端。该区段是 HTTP，不能跨不可信网络。代理还应对控制台请求做访问限制与认证限流，不把凭据写入访问日志。
- 控制台地址为 `PANEL_ORIGIN` 加 `/panel`，账名固定 `panel`。普通 OBS 源继续访问 `/overlay`，订阅只读 `/events`；如需保护当前播出数据，请在代理或防火墙上限制图文层的访问。图文层不是公开分发服务。

---

## 常见问题

**Q：启动报 `EADDRINUSE`？**
端口被占用，多半是已经开着一个实例。关掉旧窗口，或换端口：`set PORT=7799 && node server.js`。

**Q：页面打不开 / 一直「连接断开」？**
确认启动服务的命令行窗口还开着（关窗即停服）；地址是 `http://localhost:7788/panel`，不是 `https`。SSE 断线后页面会每 1.5 秒自动重连，服务恢复后无需刷新。

**Q：改了代码不生效？**
`public/` 下的前端文件刷新页面即可；改了 `server.js`、`src/scoring.js`、`public/js/tile-count.js` 必须重启服务（`require` 有缓存）。

**Q：OBS 里画面不更新或空白？**
右键浏览器源 →「刷新页面」。服务重启后 OBS 需要重新加载一次；确认 URL 是 `overlay` 而不是 `panel`。

**Q：头像不显示？**
图片实际在 `data/uploads/`，通过 `/uploads/文件名` 访问。手工拷贝时不要改扩展名与大小写；跨机器迁移请整个 `data/` 一起搬。

**Q：和了结算 5 秒就消失了，能留住吗？**
右上角「自动清屏」改成「关」即可；也可以改成 8 / 10 / 15 秒。「清屏」按钮上的倒计时就是剩余时间。

**Q：Ctrl+Z 撤销一次，为什么回退了好几步？**
一步 = 一次完整操作（发布和了、换人、套用阵容等），不是一次点击。粒度表见 [docs/USAGE.md](docs/USAGE.md) 的「撤销粒度」一节。

**Q：算出来的点和预期不一样？**
先确认三件事：门清/非门清开关、符数是否被规则锁定（按钮变灰时上方会写原因）、场供与供托是否为当前值。算点口径是 M 联盟（上限三倍满），与雀魂等平台的累计役满规则不同。

**Q：能局域网让别的机器看图文层吗？**
服务默认只监听 `127.0.0.1`。只给局域网看图文层时，显式设置 `HOST=0.0.0.0` 与 `ALLOWED_HOSTS=screen.example.test`（按实际 Host 填写），服务会拒绝控制台、完整状态、选手库和写接口；仍应配合防火墙。需要远程操作时，按上面的「远程控制台与 HTTPS 代理」配置，不能仅依赖 `X-Zhibo-Client` 请求头。

**Q：为什么直接用 `curl` 调用写接口返回 403？**
写接口除要求 `X-Zhibo-Client: panel`、`Content-Type: application/json` 外，还校验当前部署的控制台权限。远程调用必须经已配置的 HTTPS 代理并通过认证；自定义请求头只是防跨站标记，不是凭据。

**Q：想换自己的牌面素材？**
替换 `public/assets/tiles/` 下的 PNG，保持文件名不变（`m1.png`…`m9.png`、`p*`、`s*`、`z1`–`z7`、赤宝 `m5r/p5r/s5r`、`back.png`）。素材授权问题见 [docs/OPEN-SOURCE.md](docs/OPEN-SOURCE.md#4-依赖与版权合规)。

**Q：数据怎么备份 / 换电脑？**
复制整个 `data/` 目录（`state.json`、`roster.json`、`uploads/`）到新机器的同名位置即可。

---

## 开发说明

- **技术栈**：原生 HTML / CSS / JavaScript + Node.js 内置 `http` / `fs` / `path`；无框架、无构建、无打包。
- **测试**：`npm test`。测试会启动独立端口，并在系统临时目录创建、销毁自己的 `DATA_DIR`，不会读写正在使用的 `data/`。
- **接口**

  | 接口 | 说明 |
  | --- | --- |
  | `GET /api/state` | 控制台完整状态（需控制台权限） |
  | `POST /api/action` | 对局操作；可选 `group`（合并撤销点）和 `label`（撤销点名称） |
  | `POST /api/preview` | 算点预览，不落库 |
  | `POST /api/upload` | 上传头像或队徽并保存引用（PNG/JPEG/WebP 签名校验） |
  | `GET /api/roster`、`POST /api/roster/*` | 选手、阵容与场况预设的读写（需控制台权限） |
  | `GET /events`、`GET /events?view=panel` | 图文层只读状态流、控制台完整状态流 |

  所有 `POST /api/*` 校验控制台权限，要求 `Content-Type: application/json` 与 `X-Zhibo-Client: panel`；API 与事件流均拒绝不匹配的 `Origin`。

- **役种引擎**（`public/js/yaku-shape.js`）：把每个役种还原成「4 面子 + 1 雀头」的结构要求（顺子/刻子、花色、点数、成对关系），用槽位打包求解能否共存；另有 `TIMING`（时点互斥）、`COMBO`（普通役升格役满）、`CONTAINS`（上位役包含下位役）三组规则。改动后建议跑一遍两两组合自检（435 对，当前 0 异常）。
- **算点**（`src/scoring.js`）：输入番 / 符 / 是否亲家 / 自摸或荣和 / 本场，输出基本点、总点数与逐家支付。
- **前端结构**：`panel.html` 与 `overlay.html` 各自内联 CSS/JS，共用 `public/js/` 下的两个 UMD 模块。没有构建步骤，改完刷新即可。

---

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/USAGE.md](docs/USAGE.md) | 使用事项与注意事项清单：开播前检查、每手流程、易错点、已知边界 |
| [docs/OPEN-SOURCE.md](docs/OPEN-SOURCE.md) | 维护者清单：许可证、敏感信息、合规、发布与文件归属 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 如何提 issue / PR、代码风格、提交信息规范 |
| [SECURITY.md](SECURITY.md) | 安全边界与私密漏洞报告渠道 |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | 社区行为准则 |
| [CHANGELOG.md](CHANGELOG.md) | 版本记录（Keep a Changelog） |

---

## 许可证

本项目以 [MIT](LICENSE) 发布，版权人 **susongyue**。

`public/assets/` 下的界面图标、麻将牌与点棒素材由项目作者自制或已获授权，随本项目一同按 MIT 发布。若你替换为自己的素材，请自行确认对应授权。

第三方依赖为 0；运行时只使用 Node.js 内置模块。详见 [docs/OPEN-SOURCE.md](docs/OPEN-SOURCE.md#4-依赖与版权合规)。
