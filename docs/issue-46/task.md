# Issue #46 · 任务拆解

- [x] T1 文档：spec.md / plan.md / task.md
- [ ] T2 红：`test/doctor-probe.test.mjs` 覆盖 200 / 401 / 网络错误 / 无 token / 无 `--probe` / file 档 401
- [ ] T3 绿：`authProbeChecks()` 单源 helper + 11 处接线 + 9 个 doctor 转 async + `doctorAll` await
- [ ] T4 文档：README.md / README.zh.md 单测计数同步；CHANGELOG Unreleased 补 #46
- [ ] T5 验证：`npm test` 全绿、`npm run smoke` 不回归
- [ ] T6 自审查（代码 5 轴 + 开源前置增量检查）→ 建 PR → Issue 评论 → A2A QA