## Why

合约已部署到 Arc 测试网（add-market-contracts），但用户、前端与运营都无法直接使用链上原始事件：前端需要市场列表、价格历史、持仓与排行；运营需要按题库开市、录入判定与依据、准备多签终裁交易；资金安全需要持续的偿付监控；"测试网 XP"积分与早期测试者徽章需要链下计算与签发。没有这一层，add-web-app 无法开始。

## What Changes

- 新增 monorepo 结构：`apps/web`（Next.js 16，承载读 API、定时任务入口与后续前端）、`packages/kismet-sdk`（链配置、合约地址与 ABI、viem 客户端、带重试的交易发送、金额与时间工具），供链下服务与前端共用。
- **零成本调度**：Vercel Schedules（Hobby）每 15 分钟触发一次合并任务（索引 → 运营 → 监控）；交易后由前端提交交易哈希即时入库；前端关键数值（价格、余额、持仓、额度）直接读链。
- **索引器**：两阶段分段 `eth_getLogs`（先发现新市场再拉市场日志），解析 Controller、Market、KismetRouter、KismetAdaptor、DisputeRegistry、KismetBadge、ProxyAdmin 事件写入 Neon Postgres；以（链 ID, 交易哈希, 日志序号）幂等；持仓只由 ERC-6909 Transfer 推导；价格点按供应量离线计算。
- **运营服务**：题库；提前量内由热钱包开市；后台确认后即时提交判定；截止满 7 天自动超时结算；争议窗口满后把待终裁市场合并为一笔 Safe MultiSend 交易供 owner 离线签名执行（服务端不持有 Safe owner 私钥）；运营交易遵循"签名 → 落库 → 广播"、同地址串行、只重发同一原始交易。
- **偿付与治理监控**：同一区块读取逐市场 USDC 余额与 totalMarketCap；监控升级、管理员变更、角色、暂停、参数变更、改判/撤销、热钱包与调度心跳；告警入库并可选 Telegram 推送。
- **积分引擎**：每次调度检查，周末（UTC 周四 00:00）后索引水位越过 1 小时宽限即结算该周"测试网 XP"（可补跑）；结构沿用 42（净交易量 + 时间加权持有分 + 邀请加成），带防刷规则（10 分钟 FIFO 往返抵消、封顶、持有区间截至卖出/转出或市场截止）；结果可复算、可审计。
- **徽章签发**：按资格规则（默认：至少 1 笔交易）签发 KismetBadge 的 EIP-712 领取签名（合约已绑定 msg.sender，接口以限流防滥用）。
- **用户写接口**：邀请码、被邀请人签名绑定（仅限无交易记录地址）、条款同意记录、徽章签名请求、回执即时入库；统一签名校验、限流与地区拦截。
- **读 API**：市场列表/详情/价格历史、用户持仓与可领奖、成交记录、排行榜与 XP、徽章资格、系统状态；只读、无鉴权、带缓存。
- Arc 工具链约束内置：EIP-1559 显式小费、RPC 瞬时错误（-32601、断连、429）有限重试、发送前 nonce 与待确认交易检查。

## Capabilities

### New Capabilities
- `chain-indexer`: 链上事件的增量索引、幂等去重、断点续传与延迟监控。
- `market-operations`: 题库、按计划开市、判定录入与提交、Safe 终裁交易准备、运营账户安全。
- `solvency-monitoring`: 偿付不变量与运营健康监控、告警与推送。
- `points-engine`: 每周测试网 XP 结算、防刷规则、邀请加成、可复算审计。
- `badge-issuance`: 早期测试者徽章的资格判定与 EIP-712 签名签发。
- `read-api`: 面向前端与第三方的只读数据接口（含排行榜）。
- `user-actions-api`: 面向用户的写接口（邀请、条款同意、徽章签名、回执入库）及统一的签名、限流与地区约束。

### Modified Capabilities
（无）

## Impact

- 新增代码：仓库根 `package.json`（pnpm workspace）、`apps/web`、`packages/kismet-sdk`、数据库迁移（Drizzle）。
- 外部依赖（零成本）：Vercel Hobby 项目（Next.js 16、Vercel Schedules 每 15 分钟、Fluid Compute）、Neon Free（经 Vercel Marketplace 开通）、Arc 测试网 RPC（主备）；可选 Telegram Bot。
- 环境：Production 对接发布部署（`deployments/5042002.json`）与主库；固定的 `staging` 分支 Preview 对接演练部署（`5042002.drill.json`）、其专属 Neon 分支库与演练热钱包/演练徽章签名者，可完整运行运营；其他 Preview 部署只读、无私钥。热钱包运营在 Production 启用前，必须确认 Safe 已接受四项管理员移交（add-market-contracts 9.6）。
- 机密：热钱包私钥（CREATOR/RESOLVER）、徽章签名者私钥以 Vercel 加密环境变量保存，仅服务端读取；Safe owner 私钥不进入服务端。
- 依赖 add-market-contracts 的合约地址、ABI（`contracts/abi/`）与事件清单（`contracts/EVENTS.md`）。
- 为 add-web-app 提供读 API 与 `kismet-sdk`。
