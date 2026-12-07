## Context

前端与 add-offchain-services 同在 `apps/web`（Next.js 16 App Router），复用 `packages/kismet-sdk`（链配置、地址、ABI、交易发送策略）。Arc 约束：USDC 为 gas 与 6 位 ERC-20 抵押品；EIP-1559 须显式小费；公共 RPC 偶发瞬时错误；合约要求按需授权与经 KismetRouter 交易（买入 receiver 必须是付款人）。用户以普通人为主，目标是"60 秒内完成首笔交易"。

## Goals / Non-Goals

**Goals:** 未登录可浏览；Circle 邮箱/社交钱包为主、外部钱包为辅；清晰的报价与费用；可靠的交易状态；持仓、领奖、XP、邀请、徽章闭环；运营后台；合规与双语；移动端可用。

**Non-Goals:** 原生 App；法币出入金；Modular 钱包（仅在 Circle 实测不达标时作为备选另行变更）；主网。

## Decisions

### D1：技术栈
- Next.js 16 App Router + React Server Components 读数据（调用读 API 或直接查询数据库层函数），交易组件为客户端组件。
- 样式：Tailwind CSS + shadcn/ui；图表：轻量图表库（如 lightweight-charts 或 Recharts，择一）。
- 状态与数据：TanStack Query（客户端轮询报价与持仓）；wagmi + viem（外部钱包）；RainbowKit（钱包连接 UI，需要 WalletConnect projectId）。
- i18n：next-intl（中/英），文案文件集中管理并校验"信息市场"用语。

### D2：Circle 用户控制钱包
- 服务端路由：创建 Circle 用户、获取 userToken/encryptionKey、初始化钱包（ARC-TESTNET）、为合约调用创建挑战（contract execution：授权、买入、卖出、领奖、领取徽章）；API Key 仅服务端。
- 前端：Circle W3S Web SDK 执行挑战（邮箱 OTP / 社交登录 / PIN）。
- 统一的"交易执行器"接口：同一笔业务（如买入）对外部钱包走 wagmi `writeContract`，对 Circle 钱包走挑战流程，界面状态一致。
- 设计文档 7.1 的 6 项清单在 W4 前实测并记录到 `apps/web/docs/circle-wallet-findings.md`。

### D3：报价
- 买入按金额：先调用 Router/Lens 视图计算可得 OT（与 KismetRouter `buyWithCollateral` 同口径，含集成费扣除），卖出按数量：曲线 `calRedeemValueByOtDelta` 扣两项费用；报价每 5 秒或输入变化刷新；提交时用滑点计算最小值。
- 限额：读取 Router `tradeLimits()` 与 `cumulativePaid(user, market)`。

### D4：交易状态机
- 状态：待授权 → 授权确认中 → 待交易 → 交易确认中 → 成功/失败；错误码映射为可读原因（滑点、限额、截止、暂停、余额不足、网络错误）；网络瞬时错误自动重试读取回执，不重复广播。

### D5：后台
- `/admin` 页面调用 add-offchain-services 的后台 API；白名单签名登录；判定与改判二次确认；Safe 交易数据一键复制，并展示 `safe-exec.sh` 命令模板。

### D6：合规
- `proxy.ts` 读取地理信息拦截受限国家（配置项）；条款同意记录在本地与服务端（地址 + 时间 + 条款版本）。

### D7：测试
- 组件与工具单元测试（Vitest + Testing Library）；Playwright 端到端：本地 anvil（部署合约 + MockUSDC）+ 本地链下服务 + 测试钱包注入（外部钱包路径）；Circle 路径以手动实测清单 + 服务端路由集成测试覆盖。

## Risks / Trade-offs

- [Circle 钱包确认弹窗无法按金额关闭、会话短] → 按实测降级为逐笔确认；外部钱包保留。
- [Circle 是否支持 Arc 测试网合约执行挑战与 USDC 作 gas 的细节] → W1 先做最小可行验证（创建钱包、转账、一次合约调用），不达标则调整方案并报告用户。
- [首笔交易需授权 + 交易两步，影响 60 秒目标] → 优化界面引导；评估 Circle 批量挑战能力。
- [公共 RPC 不稳定] → 报价失败重试与降级提示；可配置 RPC。

## Migration Plan

与 add-offchain-services 同一 Vercel 项目；先 Preview 验收再 Production。

## Open Questions

- Circle Developer Console 账户（App ID、API Key、社交登录 OAuth 配置）与 WalletConnect projectId 由用户注册提供。
- 受限地区清单的最终版本（默认包含美国）。
