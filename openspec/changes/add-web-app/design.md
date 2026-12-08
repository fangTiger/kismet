## Context

前端与 add-offchain-services 同在 `apps/web`（Next.js 16 App Router），复用 `packages/kismet-sdk`（链配置、地址、ABI、交易发送策略）。Arc 约束：USDC 为 gas 与 6 位 ERC-20 抵押品；EIP-1559 须显式小费；公共 RPC 偶发瞬时错误；合约要求按需授权与经 KismetRouter 交易（买入 receiver 必须是付款人）。用户以普通人为主，目标是"60 秒内完成首笔交易"。

## Goals / Non-Goals

**Goals:** 未登录可浏览；Circle PIN 钱包为主、外部钱包为辅；清晰的报价与费用；可靠的交易状态；持仓、领奖、XP、邀请、徽章闭环；运营后台；合规与双语；移动端可用。

**Non-Goals:** 原生 App；法币出入金；Modular 钱包（仅在 Circle 实测不达标时作为备选另行变更）；主网。

## Decisions

### D1：技术栈
- Next.js 16 App Router + React Server Components 读数据（调用读 API 或直接查询数据库层函数），交易组件为客户端组件。
- 样式：Tailwind CSS + shadcn/ui；图表：轻量图表库（如 lightweight-charts 或 Recharts，择一）。
- 状态与数据：TanStack Query（客户端轮询报价与持仓）；wagmi + viem（外部钱包）；RainbowKit（钱包连接 UI，需要 WalletConnect projectId）。
- i18n：next-intl（中/英），文案文件集中管理并校验"信息市场"用语。

### D2：Circle 用户控制钱包
- 首期采用 PIN 与安全问题初始化。沙箱使用夹具开发，Preview 开放前按 wallet-access 规范记录真实验证。邮箱 OTP 与社交登录留待后续启用，分别配置 SMTP 与 OAuth，并使用 deviceId → deviceToken → userToken 流程。
- 服务端生成账户标识。浏览器以安全 Cookie 携带不透明令牌，数据库只保存令牌与恢复码哈希。恢复码只展示一次，允许从新设备恢复会话。Circle userToken 与加密密钥仅临时传给当前会话浏览器，有效期以实际返回为准。服务端签发与设备 Cookie 绑定的短期凭据证明，允许创建挑战与 SDK 执行复用同一份 userToken。
- 钱包类型：EOA（Arc 以 USDC 付 gas，无需 SCA 的代付能力；避免 ERC-1271/6492 签名验证问题）。
- 服务端路由持有 API Key，为授权、买入、卖出、领奖、领取徽章创建合约执行挑战，并绑定会话钱包、白名单合约与方法；**确认界面保持开启**（满足"用户主动触发、无静默签名"）。
- 交易状态异步：执行器轮询 Circle 交易状态直至得到链上哈希与回执，再提交回执入库。
- 统一交易执行器：外部钱包（wagmi 同步回执）与 Circle（挑战 + 异步轮询）对界面暴露同一状态机与业务幂等键。

### D3：报价、限额与链上直读
- 买入按预算：与 KismetRouter `buyWithCollateral` 同口径（预算先扣集成费，费率读 `integratorConfig()`），经 eth_call 调用曲线/Lens 的模拟函数（nonpayable 也可 eth_call）得到 OT（tick 整数倍）与预计实付；卖出按数量（向下取整到 tick）计算净回款；也可用 kismet-sdk 的 TS 版 PowerMath 做即时预估，提交前以链上报价为准。
- 限额：`tradeLimits()`；单笔最低以预计实付比较；剩余额度 = `maxPerMarket − cumulativePaid(user, market)`。
- 价格、余额、持仓、额度直接读链，经服务端 RPC 代理（缓存与限流，减少公共 RPC 429）；列表与历史来自读 API。
- 隐含概率 = 结果边际价格 / 全部结果边际价格之和。

### D4：交易状态机
- 状态：待授权 → 授权确认中 → 待交易 → 交易确认中 → 成功/失败；错误码映射为可读原因（滑点、限额、截止、暂停、余额不足、网络错误）；网络瞬时错误自动重试读取回执，不重复广播。Circle 业务键按账户隔离，SDK 确认后先轮询 Circle 状态，再复用链上回执和最小区块水位刷新。取消保留原挑战，明确过期后才能更换挑战。

### D5：后台
- `/[locale]/admin` 页面调用后台 API；白名单签名登录；判定、改判与撤销二次确认；Safe 交易数据逐字段复制，并展示 `safe-exec.sh` 命令模板。
- 运营会话保护判定队列、回执查询与偿付快照的读取。待确认判定通过只读接口轮询；偿付快照和监控共用固定区块高度的 multicall。

### D6：合规
- `proxy.ts` 仅信任 Vercel 或显式受信代理提供的国家头，默认改写受限地区的页面请求。用户写入由服务端策略拒绝，读 API 保持可用。
- 双语条款正文提供版本和 Keccak-256 内容哈希。交易执行前根据地址、版本和哈希读取签名记录，同意后在服务端与本地保存版本、哈希和时间。

### D7：测试
- 组件与工具单元测试（Vitest + Testing Library）；Playwright 端到端保留一条主流程：本地 anvil（部署合约 + MockUSDC）+ 本地链下服务 + 注入测试钱包：浏览 → 买入 → 卖出 → 后台判定 → 模拟 Safe 终裁 → 领奖；Circle 路径以前置验证记录 + 服务端路由集成测试 + Preview 手动实测覆盖。

## Risks / Trade-offs

- [Circle 钱包确认弹窗无法按金额关闭、会话短] → 按实测降级为逐笔确认；外部钱包保留。
- Circle 对 Arc 测试网 EOA、合约挑战及 USDC 费用的支持，以 PIN 探针和 Preview 实测为准。若关键项不达标，调整方案后再开放。
- [首笔交易需授权 + 交易两步，Router 无 permit] → 界面引导；60 秒指标从钱包已注资开始计时，注资单独统计。
- [超时结算市场领奖需逐结果授权，Circle 用户多次确认] → 顺序引导与进度提示。
- [启用 Circle 社交登录后，Preview 动态域名可能无法回调] → 启用该方式前确认，必要时为 Preview 配置固定别名域名。
- [公共 RPC 不稳定] → 报价失败重试与降级提示；可配置 RPC。

## Migration Plan

与 add-offchain-services 同一 Vercel 项目；先 Preview 验收再 Production。

## Open Questions

- Circle Developer Console 账户（App ID、API Key、社交登录 OAuth 配置）与 WalletConnect projectId 由用户注册提供。
- 受限地区清单的最终版本（默认包含美国）。
