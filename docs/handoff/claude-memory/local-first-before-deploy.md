---
name: local-first-before-deploy
description: Kismet 先在本地连真实 Arc 测试网+Neon 把全部功能跑通，再部署；RPC 暂用公共节点
metadata:
  node_type: memory
  type: feedback
  originSessionId: 39d650b9-4bd0-47f2-aaa7-c97992f7f8d4
  modified: 2026-12-07T13:57:44.937Z
---

2026-12-07 用户要求：先不部署 Vercel，本地把所有功能推进完（链下服务端到端 + 前端），由 Codex 开发、Claude Code 全程盯着审查；备用/专用 RPC 先不弄，用 Arc 公共 RPC `https://rpc.testnet.arc.io`。

**Why:** 用户质疑"本地流程都验证完了吗"——之前只在 anvil/PGlite 测过，首次连真实 Arc 就暴露了限流、getLogs 10000 块上限、无日志等问题。
**How to apply:** 新功能完成后先做本地真实网络端到端（`apps/web/scripts/e2e-local.mts`，HTTPS 自签证书跑 `next dev`），全绿再谈部署。停开发服务器用端口查 PID（`lsof -ti :3001`），不要 `pkill -f "next dev"`——会误杀 prompt 里含该文本的 codex 进程。相关：[[arc-long-term-direction]]、[[kismet-arc-testnet-deployment]]
