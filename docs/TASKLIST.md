更新时间：2026-12-07 10:21（UTC+8）

# 活表

T002–T006 已全部验收，暂无本轮未完成任务。实际 OBS 内嵌浏览器与部署用 HTTPS 代理的验证范围见 `docs/HANDOFF.md`。

# 已完成归档

| ID | 描述 | 完成日期 | 产物位置 |
|---|---|---|---|
| T001 | 审查后端、前端及测试并复核运行结果 | 2026-12-07 | 本次会话的代码审查意见；docs/HANDOFF.md |
| T002 | 修正切上满贯、流局本场累加、南四局终局供托分配并补充纯函数测试 | 2026-12-07 | src/scoring.js；src/round.js；test/scoring.test.js；test/round.test.js；server.js；README.md；docs/USAGE.md |
| T003 | 实现结算防重、统一预览和发布校验、错误反馈和清屏倒计时 | 2026-12-07 | src/settlement.js；server.js；public/panel.html；public/overlay.html；test/security-smoke.test.js；docs/USAGE.md |
| T004 | 状态、选手库与图片先落盘后发布；写失败不消耗撤销；正常退出排空 | 2026-12-07 | src/storage.js；server.js；public/panel.html；test/storage.test.js；test/security-smoke.test.js；`npm test` 54/54 |
| T005 | 默认仅本机；非回环只读图文层；远程控制台经可信 HTTPS 代理和认证 | 2026-12-07 | src/access.js；server.js；public/panel.html；test/access.test.js；README.md；SECURITY.md；`npm test` 58/58 |
| T006 | 共用役种规则与牌张校验；稳定选手、阵容和预设标识；减少无效刷新；拆分 SSE 并补浏览器回归 | 2026-12-07 | public/js/yaku-rules.js；public/js/yaku-shape.js；public/panel.html；public/overlay.html；src/identity.js；src/state-feed.js；test/rules.test.js；test/identity.test.js；test/state-feed.test.js；`npm test` 71/71；Windows Chromium 验收见 `docs/HANDOFF.md` |
