## Context

合约已在 Arc 测试网发布（`contracts/deployments/5042002.json`，演练部署 `5042002.drill.json`），ABI 在 `contracts/abi/`，事件清单在 `contracts/EVENTS.md`。Arc 实测约束：USDC 同为 18 位原生 gas 与 6 位 ERC-20；EIP-1559 须显式小费；公共 RPC 偶发 -32601、断连、429；确定性终局。高权限归 Safe 2/3，热钱包仅 CREATOR/RESOLVER。团队 1~2 人、**零资金**（用户已确认：Vercel Hobby + Neon Free，15 分钟调度 + 链上直读）。经 Claude 顾问与 Codex 第一轮评审修订。

## Goals / Non-Goals

**Goals:** 零成本可运行；索引幂等、两阶段、可续传；运营交易不重复、不冲突；判定即时、终裁批量导出、超时自动结算；治理与偿付监控；XP 规则可复算且防刷；接口契约清晰。

**Non-Goals:** 分钟级新鲜度（交由链上直读与回执入库弥补）；自动执行 Safe 终裁；主网。

## Decisions

### D1：pnpm monorepo
- `apps/web`（Next.js 16 App Router）：`/api/*` 读写接口、`/api/cron/tick` 调度入口、后台 API；前端页面属 add-web-app。
- `packages/kismet-sdk`：链配置（主备 RPC）、类型化地址与 ABI（由部署记录与 `contracts/abi` 生成，支持发布/演练两套）、viem 客户端、PowerCurve 数学（TS 移植，与链上 `simMarginalPrice` 对拍）、交易签名与发送工具。前端与服务端共用；签名发送模块仅服务端导入。

### D2：数据库与锁
- Neon Free（Vercel Marketplace 开通），Drizzle + drizzle-kit 迁移；测试用 PGlite。
- 使用 Neon serverless 驱动的 Pool（WebSocket）在**单次请求内**创建并关闭；Node 版本 ≥ 22。
- **不用会话级 advisory lock**（Neon PgBouncer 为 transaction 模式）：任务互斥用租约表 `job_lock(name, holder, locked_until)`（条件 UPDATE 抢锁，超时可接管）；关键写入段内用 `pg_try_advisory_xact_lock`。

### D3：调度（零成本）
- Vercel Schedules（Hobby，每计费周期 5,000 次调用上限、存在抖动、可能重叠或重复投递、失败不自动重试）：Production 每 15 分钟（约 2,880 次/月），`staging` 每 30 分钟（约 1,440 次/月），合计约 4,320 次/月在额度内；无演练活动时可停用 staging 调度。调度触发 `/api/cron/tick`，鉴权使用 Vercel 调度请求凭据（如 `CRON_SECRET` Bearer，以官方文档为准），按顺序执行：索引（含待处理回执队列）→ 运营（开市、超时结算、终裁交易准备）→ 监控 → 积分（结算所有已满足水位条件的未结算周）；每步有时间预算（总时长 < 270 秒），超时安全退出保存进度。
- 新鲜度补偿：前端交易确认后调用"回执入库"接口（在租约锁内把有序索引推进到该区块，超限则入队）；前端关键数值直接读链（经服务端 RPC 代理以减少 429）。
- Neon Free 自动休眠可在两次调度之间生效；读接口靠 CDN 缓存与内存限流尽量不唤醒数据库；**计算时用量需在 Preview 运行一周实测**，接近免费额度时降低调度频率或调整缓存。

### D4：索引
- 两阶段：先 Controller `CreateNewMarket` 发现新市场，再拉"已知 ∪ 新市场"及固定合约日志；RPC 在事务外，写入事务内重读游标、写事件与派生、推进游标。
- 唯一键（chainId, txHash, logIndex）；按（block, txIndex, logIndex）有序应用。
- 持仓只由 ERC-6909 Transfer 推导；领奖人由同交易"用户→Router"Transfer 关联；价格点由供应量经 TS 版 PowerMath 计算；所有派生表可由原始事件全量重建。

### D5：运营交易发送器
- 签名 → 写 `pending_tx`（业务键唯一、发送地址、nonce、原始交易、哈希）→ 广播；同一发送地址用数据库锁串行；瞬时错误只重发同一原始交易；超时未确认按同 nonce 提价替换（记录替换链）；费用：priority 1 gwei、maxFee = max(2×baseFee, 40 gwei)。
- 业务键示例：`open:<题目id>`、`resolve:<questionId>:<序号>`、`timeout:<questionId>`。

### D6：Safe 终裁导出
- 用 MultiSendCallOnly v1.4.1（`0x9641d764fc13c8B624c04430C7356C1C7C8102e2`，已确认在 Arc 测试网部署）合并多笔 `finalise`，Safe 交易 operation = DELEGATECALL（否则 `finalise` 的调用者会变成 MultiSend 而非 Safe）；扩展 `contracts/script/safe-exec.sh` 支持 operation 参数且仅对该地址允许 DELEGATECALL；按当前 Safe nonce 生成 safeTxHash；nonce 或集合变化即失效重生成；后台给出 `safe-exec.sh` 命令模板。

### D7：鉴权与审计
- 后台：ERC-4361 完整校验、nonce 一次性、HttpOnly/Secure/SameSite=Strict 会话、仅 EOA、可撤销；写操作审计表。
- 用户写接口：EIP-191 用途绑定消息（用途、地址、chainId、nonce、过期）+ nonce 一次性 + 限流（Postgres 计数，零成本）。
- 机密：发布热钱包与发布徽章签名者私钥、Telegram Token 为 Vercel 敏感环境变量，仅 Production；演练热钱包与演练徽章签名者私钥仅下发给**固定的演练 Preview 分支**（见 D8），其他 Preview 部署不下发任何私钥。

### D8：环境
- Production：发布部署 + 主库 + 发布热钱包（仅 Production 下发私钥）。
- 演练 Preview：只有一个固定 Git 分支（`staging`）的 Preview 部署可写（Vercel 环境变量按分支限定，Neon 为该分支固定的一个分支库），使用演练部署 + **独立的演练热钱包与演练徽章签名者**（新生成，由主持人用部署者当前仍持有的演练合约 DEFAULT_ADMIN 授予其演练 Adaptor 的 CREATOR/RESOLVER，并撤销演练合约上发布热钱包的这两个角色），Preview 可完整运行开市、判定与超时结算，与 Production 的 nonce 互不干扰；演练徽章签名者由部署者对演练 Badge 调用 `setSigner` 设置；该分支使用 Circle 测试环境凭据（与 Production 隔离）。其他功能分支的 Preview 部署只读（无私钥、无调度写操作），避免多个分支驱动同一演练钱包。
- 由环境变量选择部署记录。

### D9：积分
- 规则见 points-engine 规范（FIFO 10 分钟配对、先抵消后封顶、时间加权持有分、邀请加成下一周生效持续 8 周）；规则以版本化常量实现；结算前检查索引水位。

### D10：可观测性与备份
- 告警表 + 系统状态接口 + 调度心跳；Vercel 运行日志。
- 备份：题库（含草稿）、邀请、条款同意、审计、`pending_tx` 和完整 `transaction_attempt` 替换链等不可重建数据由 GitHub Actions（公开仓库免费）每周导出，**上传前用 age 以用户持有的公钥加密**（私钥不进入 CI 与仓库），以加密制品保存（零成本）；**恢复演练**：每次结构变更后把最近导出恢复到 Neon 分支库并校验；派生数据可由事件重建。

## Risks / Trade-offs

- [15 分钟调度 + 抖动，列表与历史滞后最多约 30 分钟] → 回执即时入库 + 链上直读关键数值 + 状态接口提示。
- [调度重叠/重复投递] → 租约锁 + 幂等写入 + 业务键唯一。
- [热钱包私钥在托管环境] → 仅 CREATOR/RESOLVER、余额监控、改判告警、应急手册。
- [公共 RPC 不稳定] → 主备 RPC、重试、服务端代理缓存。
- [积分仍可被多地址刷] → 测试网 XP 无货币价值、规则可调、加成有上限。

## Migration Plan

开通 Neon → 迁移 → `staging` Preview（演练部署、演练热钱包）完整验证运营与读 API → 确认 Safe 已接受管理员移交 → Production 启用运营交易。回滚：撤回部署；派生数据可重建。

## Open Questions

- Telegram 告警是否启用（Bot Token 与 Chat ID）。
- 后台白名单地址（运营 EOA，由用户提供或主持人生成）。
