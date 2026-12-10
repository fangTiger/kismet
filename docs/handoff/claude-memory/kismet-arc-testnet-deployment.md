---
name: kismet-arc-testnet-deployment
description: Kismet 合约已部署 Arc 测试网（2026-12-07），Safe 已接管管理员（12-08）；待办：12-14 11:05 后超时结算；Arc 工具链坑
metadata:
  node_type: memory
  type: project
  originSessionId: 39d650b9-4bd0-47f2-aaa7-c97992f7f8d4
  modified: 2026-12-07T03:17:16.974Z
---

2026-12-07 Kismet 合约（add-market-contracts）已发布到 Arc 测试网（5042002），仓库 git@github.com:fangTiger/kismet.git。

- 发布记录：`contracts/deployments/5042002.json`（回执 `broadcast/Deploy.s.sol/5042002/run-1796609521084.json`，run-latest 已被演练覆盖）。Controller 代理 0xc35222B43B7b305C877E317119B544fE27aEd095，Router 代理 0x852A285f6BFb3F615Cfa83C49b835c34bb4A11eF，Adaptor 0xA93b6876824D3641Cfc1D01cEe941B71CD11a0E5，Badge 0x30c9cDde0C9244DC868f2F163eAde30EB839Ce31。12 个合约已在 explorer.testnet.arc.io 验证源码。
- Safe 2/3（v1.4.1）：0x2AcC8647eD5a741dF252B6A7FBA644bBe93e7Cbf，owner 私钥与部署者/热钱包/徽章签名者/演练交易者私钥均在 `contracts/.env`（git 忽略，测试网专用，由 Claude 生成；主网前必须换成用户自己的 owner）。
- 演练：`deployments/5042002.drill.json` 与 `5042002.drill-state.json`；演练参数在 scratchpad 的 drill.env（会话临时，README 有实际参数记录）。

**待办：** (1) ✅ 2026-12-08 已完成：Safe 接受发布版与演练版四项 DEFAULT_ADMIN 移交，严格 Verify 通过，9.6 已勾（提交 a306b01）；(2) 2026-12-14 11:05:27 CST 后 `script/arc-drill.sh 3` 完成超时结算与领奖 → 勾 9.7，然后归档 OpenSpec 变更。命令见 contracts/README.md。

**How to apply（Arc 工具链坑）：** forge script 本地模拟不支持 Arc USDC 预编译（涉及 USDC 的交易用 cast）；forge create 报 -32601（用 cast send --create）；EIP-1559 需显式 `--priority-gas-price 1gwei`；RPC 偶发 -32601/断连要重试；Blockscout 用 v2 standard-input 接口（verify-blockscout.sh）。zsh 下别用 `=====` 做分隔符。

**2026-12-08 进度：** 链下服务与前端（add-offchain-services、add-web-app）本地开发完成并连真实 Arc 演练合约验证（最新提交 60e7012）。剩余：Circle 钱包（web 第 0、4 组，等用户 App ID/API Key）、部署（用户要求暂缓）、offchain 10.2a 备份恢复演练。本地验证方法：`apps/web/scripts/e2e-lifecycle.sh`（建题→开市→买卖→判定→Safe 终裁→领奖）、`e2e-local.mts`、`pnpm --filter web test:e2e`（anvil+本地 PG 全流程）。演练热钱包/交易者测试 USDC 常不足，部署者可转账补充。Next 坑：不得用 serverExternalPackages（SSR 第二份 React 全站 500），CDP SDK 用占位模块；RPC 代理允许领先链头 64 块。

**2026-12-09 Blitz 第二批（2.1–2.3）完成并推送 92a6798**：`BLITZ_SIGNER_PRIVATE_KEY` 已写入 apps/web/.env.local（地址 0x6f61…b125，与链上签名者一致）；迁移 0005_blitz 已应用到 Neon 开发库。真实验证用 DRILL_TRADER 与 DEPLOYER 两个账户对押，手动 curl `/api/cron/tick` 触发兜底结算。Arc 公共 RPC 偶发 -32601，下注需带重试并先查 `positionInfo`。3.x 索引/XP/Circle 已完成推送 dd90e58（迁移 0006 已应用 Neon 开发库，XP 默认规则改为 xp-v2-blitz，每周 Blitz 上限 500 XP 为主持人默认值、用户未另定）。剩余 4.x `/blitz` 页面（待界面方向）、5.2 演练（涉及 Safe 轮换签名者与 Guardian 暂停，需先征得用户同意）。
