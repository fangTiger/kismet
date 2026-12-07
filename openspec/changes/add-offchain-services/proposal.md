## Why

合约已部署到 Arc 测试网（add-market-contracts），但用户、前端与运营都无法直接使用链上原始事件：前端需要市场列表、价格历史、持仓与排行；运营需要按题库开市、录入判定与依据、准备多签终裁交易；资金安全需要持续的偿付监控；"测试网 XP"积分与早期测试者徽章需要链下计算与签发。没有这一层，add-web-app 无法开始。

## What Changes

- 新增 monorepo 结构：`apps/web`（Next.js 16，承载读 API、定时任务入口与后续前端）、`packages/kismet-sdk`（链配置、合约地址与 ABI、viem 客户端、带重试的交易发送、金额与时间工具），供链下服务与前端共用。
- **索引器**：Vercel Schedules 每分钟触发，从数据库记录的最后处理区块起分段 `eth_getLogs`，解析 Controller、Market、KismetRouter、KismetAdaptor、DisputeRegistry、KismetBadge 事件写入 Neon Postgres；按（区块号, 日志序号）幂等去重；记录索引延迟。
- **运营服务**：题库（题目、结果、开盘/截止时间、分类、依据要求）；到点由热钱包经 KismetAdaptor 开市并下种子单；截止后由运营在后台录入判定与依据链接、由热钱包提交 `resolve`；争议窗口满后生成 Safe 终裁交易（safeTxHash 与 calldata），由 Safe owner 离线签名执行（服务端不持有任何 Safe owner 私钥）。
- **偿付监控**：每分钟检查每个未结算市场 USDC 余额 ≥ totalMarketCap、热钱包余额、待确认交易、索引延迟、判定改判与撤销、名单外角色授予；异常写告警表并（若配置）推送 Telegram。
- **积分引擎**：每周四 00:00 UTC 结算"测试网 XP"，结构沿用 42（交易量 + 持有至结算 + 邀请加成），带防刷规则；结果可复算、可审计。
- **徽章签发**：按资格规则（默认：测试网期间完成至少 1 笔交易的地址）为用户签发 KismetBadge 的 EIP-712 领取签名。
- **读 API**：市场列表/详情/价格历史、用户持仓与可领奖、成交记录、排行榜与 XP、徽章资格、系统状态；只读、无鉴权、带缓存。
- Arc 工具链约束内置：EIP-1559 显式小费、RPC 瞬时错误（-32601、断连、429）有限重试、发送前 nonce 与待确认交易检查。

## Capabilities

### New Capabilities
- `chain-indexer`: 链上事件的增量索引、幂等去重、断点续传与延迟监控。
- `market-operations`: 题库、按计划开市、判定录入与提交、Safe 终裁交易准备、运营账户安全。
- `solvency-monitoring`: 偿付不变量与运营健康监控、告警与推送。
- `points-engine`: 每周测试网 XP 结算、防刷规则、邀请加成、可复算审计。
- `badge-issuance`: 早期测试者徽章的资格判定与 EIP-712 签名签发。
- `read-api`: 面向前端与第三方的只读数据接口。

### Modified Capabilities
（无）

## Impact

- 新增代码：仓库根 `package.json`（pnpm workspace）、`apps/web`、`packages/kismet-sdk`、数据库迁移（Drizzle）。
- 外部依赖：Vercel 项目（Next.js 16、Vercel Schedules、Fluid Compute）、Neon Postgres（经 Vercel Marketplace 开通）、Arc 测试网 RPC；可选 Telegram Bot。
- 机密：热钱包私钥（CREATOR/RESOLVER）、徽章签名者私钥以 Vercel 加密环境变量保存，仅服务端读取；Safe owner 私钥不进入服务端。
- 依赖 add-market-contracts 的合约地址、ABI（`contracts/abi/`）与事件清单（`contracts/EVENTS.md`）。
- 为 add-web-app 提供读 API 与 `kismet-sdk`。
