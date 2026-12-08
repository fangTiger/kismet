---
name: circle-wallet-setup
description: Kismet 的 Circle 用户控制钱包：首期 PIN 流程（不做 Google/邮箱）、凭证位置、WalletConnect projectId 来源、用户管理钱包地址
metadata:
  node_type: memory
  type: project
  originSessionId: 39d650b9-4bd0-47f2-aaa7-c97992f7f8d4
  modified: 2026-12-08T02:39:00.091Z
---

2026-12-08 用户决定：Circle 用户控制钱包首期用 **PIN 流程**，暂不启用 Google 登录与邮箱 OTP（Google OAuth 配置教程已记录在 `apps/web/docs/circle-setup.md`，以后启用照做）。钱包类型 EOA、链 ARC-TESTNET（官方确认支持，未指定默认 EOA）。

- Circle 测试网 API Key（`CIRCLE_API_KEY`）与 App ID（`NEXT_PUBLIC_CIRCLE_APP_ID`）只在 `apps/web/.env.local`（git 忽略，600）；Key 曾在对话中出现，**主网前须轮换**。接口要点见 `apps/web/docs/circle-api-notes.md`（Codex 沙箱无网络，靠此文档开发）。
- PIN 首期身份模型：服务端生成 Circle userId，设备 Cookie 会话 + 一次性显示的恢复码（库内存哈希）。
- WalletConnect projectId：取自 Vercel 项目 arc-hadron（arc-lepton 部署的 arc-signal-ledger 是 sensitive 变量读不出），已写入 Kismet Vercel 三环境与本地 `.env.local`；Reown 校验有效。
- 用户本人管理钱包 `0xb7394E865eB6f22dF7aA199E59887e8aac0947a2` 已加入 `ADMIN_ALLOWED_ADDRESSES`（本地 + Vercel 三环境）。

**How to apply:** Circle 相关改动遵循 PIN 首期方案；启用社交/邮箱时先按 circle-setup.md 让用户完成后台配置。相关：[[arc-long-term-direction]]、[[local-first-before-deploy]]
