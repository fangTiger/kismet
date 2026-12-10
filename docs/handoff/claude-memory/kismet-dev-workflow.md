---
name: kismet-dev-workflow
description: Kismet 主持人工作方式（Codex 开发、三方评审、前端验收标准）与 2026-12-08 迁移到新电脑后的环境要点
metadata:
  node_type: memory
  type: feedback
  originSessionId: acd8a1d1-7aff-486d-9dc9-12c3a0ff4778
  modified: 2026-12-08T17:24:03.218Z
---

用户 2026-12-08 迁移到新电脑（仓库 /Users/captain/python/claude/kismet）时重申的工作方式：

- OpenSpec 规范先行；重大决策由 Claude 顾问（子 Agent）与 Codex（exec 模式）独立评审，三方一致后再做。
- 开发交给 Codex：`codex exec --skip-git-repo-check -s workspace-write -C <仓库> -o <绝对路径> "<任务书>" < /dev/null`；任务书必须写明不得提交、不得读取 .env*；Codex 沙箱无网络，依赖由主持人装。主持人审查、本机复跑测试、真实网络验证（Arc 测试网 + Neon），通过后提交推送。
- 前端验收必须含 `next build` → `next start` 各页面首屏 200，且用 Playwright 截图审查界面（42.space 式蓝色深色交易终端，整体化、去卡片化）。
- 每批新任务开始前先和用户确认。

**Why:** 用户的固定协作模式，换电脑后明确重申。
**How to apply:** 新电脑环境坑：Foundry 需先联网装 solc 0.8.30（`forge build --use 0.8.30`），否则 `--offline` 测试与 SDK 集成测试全挂；`age` 需 `brew install age`；Playwright 用 `pnpm --filter web exec playwright install chromium`（根目录 npx 找不到）；本机 npm 代理配置有笔误（`htp:`），npm 命令会报 EINVALIDPROXY，pnpm 和 curl 不受影响（未改用户配置）；GitHub 走 SSH，身份 fangTiger，gh CLI 未登录。真实流程（apps/web/scripts/e2e-lifecycle.sh）：建题后必须在 opensAt **之前**触发 tick 开市，过了开盘时间系统会把题目标为 failed；Safe 终裁用导出命令，执行者设 `SAFE_EXECUTOR_PRIVATE_KEY=$SAFE_OWNER_1_PRIVATE_KEY`，`SAFE_EXEC_STATE_DIR` 指到 scratchpad 避免写进 deployments/。2026-12-09 已在演练部署跑通一轮（市场 0xe422…a206）。相关：[[local-first-before-deploy]]、[[kismet-arc-testnet-deployment]]
