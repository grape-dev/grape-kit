# Issue #46 · 任务拆解

- [x] T1 文档：spec.md / plan.md / task.md
- [x] T2 红：`test/doctor-probe.test.mjs` 覆盖 200 / 401 / 网络错误 / 无 token / 无 `--probe` / file 档 401 / 5xx
- [x] T3 绿：`authProbeChecks()` 单源 helper + 11 处接线 + 9 个 doctor 转 async + `doctorAll` await
- [x] T4 文档：README.md / README.zh.md 单测计数 521→529；CHANGELOG Unreleased 补 #46
- [x] T5 验证：`npm test` 529/529 全绿、`npm run smoke` 全部 [ok]
- [ ] T6 自审查（代码 5 轴 + 开源前置增量检查）→ 建 PR → Issue 评论 → A2A QA