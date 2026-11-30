# 开源前检查清单

目标：把这个仓库安全、合规地推到 GitHub，别人 clone 下来能跑，你也不会因为素材或个人信息被找上门。

**当前状态**：代码可以直接开源（零依赖、无密钥、无绝对路径）。

- `data/` 内是真人姓名与照片，已通过 `.gitignore` 排除，仍需在每次提交前用 `git status` 复核
- `public/assets/` 的牌面、点棒素材由项目作者自制或确认已获授权，可随项目按 MIT 发布
- `LICENSE` 已填写版权人 `susongyue`，SPDX 标识与 `package.json` 一致
- 自动化回归已加入 `npm test`，CI 会在 push / PR 时运行

---

## 1. 许可证选择

### 1.1 三种常见选择

| 许可证 | 别人可以做什么 | 必须做什么 | 适合你，如果… |
| --- | --- | --- | --- |
| **MIT** | 随便用、改、商用、闭源再发布 | 保留版权声明与许可证原文 | 就想让工具被更多人用，不计较别人怎么改 |
| **Apache-2.0** | 同上 | 同上 + 标注修改过的文件 + 保留 `NOTICE` | 有公司会用，或你在意**专利授权**条款 |
| **AGPL-3.0** | 用、改，但**通过网络提供服务也要开源** | 衍生作品同样 AGPL | 你担心有人拿去做闭源收费服务 |

其他：`GPL-3.0`（分发才触发，SaaS 不触发）、`MPL-2.0`（文件级 copyleft）、`Unlicense`/`CC0`（放弃一切权利，不建议用于代码）。

### 1.2 对本项目的建议

**推荐 MIT**。理由：

- 这是一个自用型直播工具，价值在于「别人拿去改一改就能用」，限制越少传播越广
- 代码量小、无专利点，Apache 的专利条款与 NOTICE 流程属于额外负担
- 如果你以后想靠它接商单，MIT 不阻碍你（你仍是版权人，可以另外授权）

选 AGPL 的唯一强理由：你发现有人拿它做成付费 SaaS 且不回馈。但那时再换协议也来得及（已发布的版本仍按旧协议）。

### 1.3 版权人怎么填

```text
MIT License

Copyright (c) 2026 <你的名字或 GitHub 用户名>
```

- 用真名、常用 ID 都行，但**要和 GitHub 账号能对上**，方便别人联系
- 年份写首次发布年份，之后不用每年改
- 多个作者就并列多行

### 1.4 素材必须单独声明

**MIT 只覆盖代码，不自动覆盖图片素材。** 本项目的牌面 / 点棒 PNG 来源需要你确认（见第 4 节）。如果素材不能开源，正确处理是：

- `LICENSE` 只写代码，保持 MIT
- README 末尾加一段「素材不在 MIT 范围内，替换后才能商用/分发」
- 更彻底：把 `public/assets/tiles/`、`sticks/` 换成自制或 CC0 素材，让整个仓库干净

---

## 2. README 的组织方式

### 2.1 结构（本项目 README 即按此组织）

```text
标题 + 一句话定位 + 3 个卖点
截图（1–3 张，放在 docs/images/）
目录（超过 5 个章节才需要）
项目简介：是什么、给谁用、**不是什么**
功能说明（表格，一行一个模块）
目录结构（树 + 文件职责表）
安装与使用：环境要求 → 获取 → 启动 → 访问地址 → 外部软件配置（OBS） → 五分钟上手
配置项说明（表格：项 / 位置 / 默认 / 说明）
常见问题（Q/A，按真实踩坑写）
开发说明（技术栈 / 接口 / 关键模块）
文档索引（指向 docs/、CONTRIBUTING、CHANGELOG）
许可证
```

### 2.2 该写与不该写

| 该写 | 不该写 |
| --- | --- |
| 第一屏就能看出「这是什么、跑起来要什么」 | 长篇背景故事、开发心路 |
| 真实的启动命令与端口 | 你本机的绝对路径（`C:\Users\xxx\...`） |
| 截图（用演示数据，不用真名真头像） | 真实选手姓名、真人照片、内网地址 |
| 已知限制与不支持的场景 | 「完美支持一切」这类无法验证的表述 |
| 指向细节文档的链接 | 把 3000 字操作手册全塞进 README |

### 2.3 截图规范

- 放 `docs/images/`，文件名用英文（`panel.png` / `overlay.png`）
- 用**演示数据**：假名字、无头像或占位头像；本项目截图即用「东云 / 白鸟 / 千夏 / 铃」
- 宽度 1600–1920 足够，单张控制在 600 KB 以内；过大就转 JPG
- README 里用相对路径引用，GitHub 会自动渲染

---

## 3. 敏感信息清理

### 3.1 本仓库实测结论

已扫描全部源码与文档（`grep` 绝对路径、盘符、用户名、密钥关键词）：

| 路径 | 内容 | 风险 | 处理 |
| --- | --- | --- | --- |
| `data/state.json` | 当前对局：四家真名、点数 | 个人信息 | 已加入 `.gitignore`，**不要提交** |
| `data/roster.json` | 选手库：真名、队伍、头像路径 | 个人信息 | 同上 |
| `data/uploads/*.jpg` | 5 张真人头像 / 队徽，可能带 EXIF 定位 | 个人信息 + 肖像权 | 同上 |
| `.workbuddy/` | 开发日志，含真名与内部讨论 | 内部信息 | 已加入 `.gitignore` |
| `tools/black-matte/` | 与本项目无关的抠图脚本 + 4.5 MB 测试图 | 仓库臃肿 | 已加入 `.gitignore` |
| `start.bat` | 使用 `%~dp0` 相对路径 | 无 | 保留 |
| 源码 / 文档 | 无硬编码密钥、无绝对路径、无内网地址 | 无 | 保留 |

> 头像若是手机拍摄，EXIF 里可能带 GPS 与设备型号。公开前用工具清一遍元数据（如 `exiftool -all= *.jpg`），或干脆换成非真人图片。

### 3.2 扫描命令（每次提交前跑一次）

```bash
# 有没有本机路径 / 用户名
git grep -nIE "[A-Z]:\\\\|/Users/|/home/"

# 有没有密钥类字样
git grep -nIiE "(api[_-]?key|secret|token|password|passwd|access[_-]?key)"

# 暂存区里都有什么（确认没有 data/、.workbuddy/）
git status --short

# 仓库里到底跟踪了哪些文件
git ls-files
```

### 3.3 已经提交过怎么办

`.gitignore` 只对**未跟踪**的文件生效。如果 `data/` 已经被提交进历史：

```bash
# 推荐：git-filter-repo（需单独安装）
git filter-repo --path data --path .workbuddy --invert-paths

# 或者改用 BFG
bfg --delete-folders data --delete-folders .workbuddy
```

清理后必须强推并通知所有协作者重新 clone。**如果泄露的是密钥，删历史不够，必须立刻吊销并换新**——历史可能已被 fork 或缓存。

### 3.4 判断标准

把仓库当成**公开网页**看待：任何出现在里面的东西，都假定全世界能看到、且永久留存（搜索引擎、镜像站会缓存）。

---

## 4. 依赖与版权合规

### 4.1 依赖情况

| 项 | 现状 | 说明 |
| --- | --- | --- |
| 运行时依赖 | **0** | 只用 Node 内置 `http` / `fs` / `path` / `url` |
| 开发依赖 | **0** | 无构建、无打包；测试使用 Node 内置 `node:test` |
| Node 版本 | `>=18` | 已写入 `package.json` 的 `engines` |
| 字体 | 只用系统字体 | 未打包任何字体文件，无字体授权问题 |
| 前端库 | 无 | 原生 DOM，无 jQuery / Vue / Chart.js |

零依赖是这个项目最大的合规优势：**没有 `node_modules`，就没有传递依赖的许可证审查**。

### 4.2 素材（本项目唯一的风险点）

`public/assets/tiles/`（34 张牌 + 3 张赤宝 + 牌背）与 `sticks/` 当前由项目作者自制或已获授权，可随 MIT 发布。若后续替换素材，仍需先回答：**图从哪来的？**

| 来源 | 能不能随 MIT 开源 | 怎么做 |
| --- | --- | --- |
| 自己画的 / 自己拍的 | 可以 | 在 README 注明作者与授权 |
| CC0 / 公共领域 | 可以 | 注明来源与许可证名称 |
| CC BY（署名） | 可以 | README + `NOTICE` 里保留署名 |
| 商业游戏拆包（雀魂、天凤、MJS 等） | **不可以** | 换素材，或用占位图，让用户自备 |
| 网上随手存的图 | 不可以（来源不明） | 同上 |

推荐做法：把素材目录换成**自制的极简牌面**（纯色底 + 文字/符号即可跑通），原素材留给你自己本地使用。这样开源仓库是干净的，别人也能一键跑起来。

### 4.3 代码来源

- 确认没有从其他项目整段复制的代码；如果有，保留其原许可证并在 `NOTICE` 中声明
- 不要使用「雀魂」「天凤」「M league」等名称与 logo 作为项目名或图标，容易构成商标侵权；描述里写「日麻 / 立直麻将」即可

---

## 5. 贡献指南

`CONTRIBUTING.md` 至少写清 6 件事（本项目已提供）：

1. **怎么把项目跑起来**（clone → `node server.js`，无需安装依赖）
2. **代码风格**：无构建、无框架、不引入第三方依赖；缩进 2 空格；提交前手动回归
3. **改哪里的什么问题**：`server.js` 状态机、`src/scoring.js` 算点、`public/js/yaku-shape.js` 役种规则
4. **提交信息规范**：`type: 简短描述`（`feat` / `fix` / `docs` / `refactor` / `style` / `chore`）
5. **PR 要求**：说明动机、改了哪些文件、怎么验证的；涉及算点或役种规则的必须给测试牌例
6. **不接受什么**：与项目定位无关的重构、引入构建工具、格式化整文件的提交

可选补充：`CODE_OF_CONDUCT.md`（行为准则）、`.github/ISSUE_TEMPLATE/`（Bug / Feature 模板）、`.github/PULL_REQUEST_TEMPLATE.md`。

---

## 6. 版本发布规范

### 6.1 语义化版本（应用型项目）

本项目是应用而非库，版本号按「**用户会感觉到什么变化**」定：

| 版本位 | 什么时候 +1 | 本项目的例子 |
| --- | --- | --- |
| MAJOR `x.0.0` | 破坏性变更：状态文件格式不兼容、数据目录结构变化、接口不兼容 | 重写 `state.json` 结构 |
| MINOR `1.x.0` | 向下兼容的新功能 | 新增役种、听牌行、自动清屏 |
| PATCH `1.0.x` | 向下兼容的修复 | 修算点边界、修布局溢出 |

### 6.2 发布流程

```bash
# 1. 更新版本号（package.json 的 version 与 CHANGELOG 顶部一致）
# 2. 更新 CHANGELOG.md，把 Unreleased 的内容归到新版本号下
# 3. 提交并打 tag
git add -A
git commit -m "chore: release v1.1.0"
git tag -a v1.1.0 -m "v1.1.0"
git push origin main --tags
# 4. GitHub → Releases → Draft a new release → 选 tag → 粘贴 CHANGELOG 摘要
```

### 6.3 CHANGELOG 写法

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，六个分类固定用：`新增 / 变更 / 修复 / 移除 / 弃用 / 安全`。

- 写**用户视角**的变化：「修复 1366 宽下发布按钮被裁切」，不写「重构 reserveYakuHeight」
- 破坏性变更放在最上面，单独标注 `⚠️ 不兼容`
- 升级说明里写清「是否需要手动迁移 `data/`」

### 6.4 发布前回归清单

先运行 `npm test`（安全边界与核心接口回归），发布前再手动过一遍：

- [ ] 发布自摸 / 荣和 / 役满 / 流局各一次，点数与手算一致
- [ ] 门清与非门清切换后番数正确
- [ ] 宝牌 5 张上限、和了牌 4 张上限仍被拦截
- [ ] 撤销能回到发布前，且不产生多余撤销点
- [ ] 1912×914 与 1366×768 下控制台无溢出
- [ ] OBS 图文层 1920×1080 显示正常，刷新页面后状态正确

---

## 7. 文件归属表

| 内容 | 放在哪个文件 |
| --- | --- |
| 项目是什么、截图、功能、安装、使用、配置项、FAQ | `README.md` |
| 许可证全文 + 版权人 + 年份 | `LICENSE` |
| 许可证标识（SPDX） | `package.json` → `"license": "MIT"` |
| 素材是否在许可证范围内、素材来源署名 | `README.md` 末尾「许可证」一节；需要时加 `NOTICE` |
| 操作细节、易错点、已知边界、应急处理 | `docs/USAGE.md` |
| 开源前检查、许可证权衡、敏感信息、合规 | `docs/OPEN-SOURCE.md` |
| 怎么提 issue / PR、代码风格、提交规范 | `CONTRIBUTING.md` |
| 版本历史（用户视角） | `CHANGELOG.md` |
| 版本号 | `package.json` → `"version"`；Git tag `vX.Y.Z` |
| 发布说明（每个 Release） | GitHub Releases（内容取自 CHANGELOG 对应段落） |
| 哪些文件不进仓库 | `.gitignore` |
| 换行符策略（`start.bat` 必须 CRLF） | `.gitattributes` |
| 行为准则 | `CODE_OF_CONDUCT.md`（可选） |
| Issue / PR 模板 | `.github/ISSUE_TEMPLATE/*.md`、`.github/PULL_REQUEST_TEMPLATE.md`（可选） |

---

## 8. 十分钟操作序列

```bash
cd zhibo

# 1. 确认不该进仓库的东西已被忽略
cat .gitignore

# 2. 初始化并检查暂存内容（重点看有没有 data/、.workbuddy/）
git init
git add -A
git status --short          # 应该看不到 data/ 与 .workbuddy/

# 3. 首次提交
git commit -m "chore: initial open source release"

# 4. 建远程仓库后推送
git remote add origin https://github.com/susongyue/mahjong-live-overlay.git
git branch -M main
git push -u origin main

# 5. 打第一个 tag 并建 Release
git tag -a v1.0.0 -m "v1.0.0"
git push origin v1.0.0
```

推之前最后确认三件事：

- [ ] `LICENSE` 里的版权人已经改成你的名字
- [ ] `data/`、`.workbuddy/`、`tools/` 没有出现在 `git ls-files` 里
- [ ] README 的截图里没有真人姓名与头像

---

## 附：本项目当前的文件状态

| 文件 | 状态 | 说明 |
| --- | --- | --- |
| `README.md` | ✅ 完成 | 含徽章、截图、配置项、FAQ、文档索引与真实 clone 地址 |
| `docs/USAGE.md` | ✅ 完成 | 使用事项与注意事项清单 |
| `docs/OPEN-SOURCE.md` | ✅ 完成 | 本文：维护者发布与合规清单 |
| `docs/images/` | ✅ 完成 | 演示数据截图，无个人信息 |
| `CONTRIBUTING.md` | ✅ 完成 | 贡献指南与测试要求 |
| `CHANGELOG.md` | ✅ 完成 | 1.0.0 起，链接指向正式仓库 |
| `LICENSE` | ✅ 完成 | MIT，版权人 `susongyue` |
| `.gitignore` | ✅ 完成 | 排除 `data/`、`.workbuddy/`、`tools/`、系统文件 |
| `.gitattributes` | ✅ 完成 | `start.bat` 固定 CRLF |
| `package.json` | ✅ 完成 | 含 `license`、`author`、`repository`、`bugs`、`homepage` |
| `test/security-smoke.test.js` | ✅ 完成 | 随机端口 + 临时数据目录的安全回归 |
| `.github/` | ✅ 完成 | Issue / PR 模板、CI、安全报告说明 |
| 素材授权 | ✅ 已确认 | 作者自制或已获授权，随 MIT 发布 |
