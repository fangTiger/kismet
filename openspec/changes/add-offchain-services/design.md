## Context

合约已在 Arc 测试网发布（`contracts/deployments/5042002.json`），ABI 在 `contracts/abi/`，事件清单在 `contracts/EVENTS.md`。Arc 实测约束：USDC 同时是 18 位原生 gas 与 6 位 ERC-20（`0x3600…0000`）；EIP-1559 交易须显式设置小费；公共 RPC 偶发 -32601、连接中断与 429；确定性终局。高权限（FINALISER、GUARDIAN、DEFAULT_ADMIN 等）归 Safe 2/3，热钱包只持 CREATOR/RESOLVER。团队 1~2 人、零资金，基础设施需尽量托管、免运维。

## Goals / Non-Goals

**Goals:**
- 一个可部署到 Vercel 的单体应用承载读 API、定时任务与（后续）前端，链下逻辑放在可复用的 SDK 包中。
- 索引器幂等、可断点续传、可观测；运营流程（开市、判定、终裁准备）可在后台完成；偿付与权限异常能及时告警。
- 测试网 XP 与徽章签发可复算、防刷、口径透明。

**Non-Goals:**
- 前端页面与钱包接入（add-web-app）。
- 自动执行 Safe 终裁（服务端不持有 Safe owner 私钥）。
- 主网部署、代币与空投。

## Decisions

### D1：pnpm monorepo
- `apps/web`：Next.js 16（App Router），承载 `/api/*` 读接口、`/api/cron/*` 定时任务入口、`/admin` 后台（本变更只做后台 API，页面在 add-web-app）。
- `packages/kismet-sdk`：链配置（Arc 测试网）、从 `contracts/deployments/5042002.json` 与 `contracts/abi/` 生成的类型化地址与 ABI、viem 客户端、交易发送器、金额/时间/位掩码工具。前端复用同一 SDK。
- 备选：独立 worker 服务（Vercel Daemons/VPS）——被否：多一套运维；当前规模下每分钟调度足够。

### D2：数据库 Neon Postgres + Drizzle
- 经 Vercel Marketplace 开通 Neon（自动注入 `DATABASE_URL`）；ORM 用 Drizzle，迁移用 drizzle-kit。
- 需要事务（索引段写入 + 进度推进），使用 `@neondatabase/serverless` 的 Pool（WebSocket）配合 `drizzle-orm/neon-serverless`；数据库客户端惰性初始化（避免 `next build` 期无环境变量崩溃）。
- 测试使用 PGlite（进程内 Postgres），无需网络与 Docker。

### D3：调度 Vercel Schedules
- 每分钟：`indexer`、`operations`（开市/判定提交/终裁准备）、`monitor`；每周四 00:00 UTC：`points`。
- 每个任务开头获取 Postgres advisory lock，防止上一次未结束时重入；任务设最大运行时长并在接近超时时安全退出、保存进度。
- 定时任务入口校验 Vercel 调度请求凭据，拒绝外部调用。

### D4：交易发送器（kismet-sdk）
- 发送前：检查发送账户 `pending` 与 `latest` nonce 一致（无待确认交易），读取 baseFee，`maxPriorityFeePerGas` 默认 1 gwei，`maxFeePerGas = max(2 × baseFee, 40 gwei)`。
- 发送记录先写入数据库 `pending_tx`（用途、nonce、calldata、哈希），再广播；重试只针对瞬时错误（-32601、连接中断、TLS EOF、429、超时），重试前先按哈希与 nonce 查回执，已上链则沿用，**绝不重复广播**。
- 与 `contracts/script/arc-drill.sh`、`safe-exec.sh` 的已验证策略一致。

### D5：事件解码与派生
- 以 ABI 解码；成交的用户地址取 KismetBuy/KismetSell；持仓由 Market 的 ERC-6909 Transfer/Mint/Burn 与 Claim 推导；价格点在每笔成交后经 FTLensV2 或 PowerCurve 报价读取（失败时降级为成交均价）。
- 所有派生表由事件重放得到，可在需要时全量重建。

### D6：后台鉴权
- 白名单地址（环境变量）+ SIWE 风格签名登录（nonce、域、过期时间），会话写 HttpOnly Cookie；写操作二次确认参数（如判定结果）回显。

### D7：机密管理
- 热钱包私钥、徽章签名者私钥、Telegram Token 为 Vercel 敏感环境变量（Production/Preview 分离，Development 不下发真实密钥）；SDK 与日志对含 key 的对象做脱敏。

### D8：积分计算
- SQL 聚合 + TypeScript 规则函数；规则版本以常量 JSON 记录并写入每周结果；结算幂等（以周为主键覆盖写）。

### D9：可观测性
- 告警表 + 系统状态接口；关键任务用 Vercel Custom Metrics 记录次数、耗时与失败（低基数属性）。

## Risks / Trade-offs

- [每分钟调度的索引延迟约 1 分钟] → 测试网可接受；前端用系统状态提示数据新鲜度；必要时前端对关键动作做链上直读。
- [热钱包私钥存于托管环境变量] → 仅 CREATOR/RESOLVER 权限、资金限额、监控余额与异常改判，失陷按 README 应急手册处置。
- [公共 RPC 不稳定与限流] → 重试、分段、可配置 RPC URL；后续可换专用 RPC。
- [Neon 冷启动与连接数] → 使用 serverless 驱动与连接池；任务内复用连接。
- [积分防刷仍可被多地址绕过] → 测试网 XP 无货币价值；规则版本化可调整。

## Migration Plan

全新上线：开通 Neon → 运行迁移 → 部署到 Vercel Preview 验证 → Production；索引器首次运行从 startBlock 回补。回滚：撤回部署；派生数据可由事件重建。

## Open Questions

- Telegram 告警是否启用（需要 Bot Token 与 Chat ID）。
- 后台白名单地址（默认使用 Safe owner 之外的运营 EOA，由用户提供或主持人生成）。
