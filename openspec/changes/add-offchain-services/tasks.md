## 1. Monorepo 与 SDK

- [x] 1.1 pnpm workspace、TypeScript、ESLint、Vitest；`apps/web`（Next.js 16）与 `packages/kismet-sdk` 骨架；Node ≥ 22（主持人负责 `pnpm install`）
- [x] 1.2 kismet-sdk：Arc 链配置（主备 RPC）；由部署记录与 ABI 生成发布/演练两套类型化地址与 ABI；6/18 位金额、时间、位掩码工具；单元测试
- [x] 1.3 kismet-sdk：TS 版 PowerMath（边际价格、买卖报价）并与链上 `simMarginalPrice`/报价对拍（anvil）
- [x] 1.4 kismet-sdk：服务端交易签名与发送（签名落库回调、同一原始交易重发、提价替换、费用策略、瞬时错误分类）；anvil 故障注入测试

## 2. 数据库

- [x] 2.1 Drizzle schema：游标、原始事件、市场、结果、成交、持仓、价格点、判定历史、争议、领奖、徽章、治理事件、题库、pending_tx、job_lock、告警、XP 周结果、邀请、条款同意、nonce、限流计数、审计、规则版本；迁移
- [x] 2.2 Pool 单请求创建/关闭的客户端封装；租约锁；PGlite 测试夹具

## 3. 索引器（chain-indexer）

- [x] 3.1 两阶段分段拉取、事务内游标推进、首次从 startBlock、主备 RPC 与重试
- [x] 3.2 事件映射：持仓仅由 Transfer、市场相关的 Arc USDC ERC-20 Transfer（含无获胜供应时转入 treasury）、奖池、KismetBuy/Sell 成交、领奖人关联、判定/撤销/应急改判/超时、争议、徽章、治理事件
- [x] 3.3 价格点按供应量计算；派生表可全量重建
- [x] 3.4 回执即时入库接口（200 返回已索引区块；超时或锁占用 202 入队；按交易哈希查询处理状态接口）：租约锁内推进有序索引到回执区块，超限入队（202），调度处理队列；校验 Kismet 交易、限流
- [x] 3.5 测试：同段新市场种子日志、重复处理幂等、中断续传、领奖归属、撤销判定、价格点与链上一致；anvil 集成测试（本地部署 + MockUSDC 跑完整市场生命周期后核对派生数据）

## 4. 运营服务（market-operations）

- [x] 4.1 题库 CRUD（链上标题唯一与 titleUsed 校验、2~32 结果、统一 otSeed 且为 tick 整数倍）
- [x] 4.2 开市（提前量、精确授权、回执解析、余额不足告警）
- [x] 4.3 即时判定提交（校验、二次确认、改判/撤销限制）与审计
- [x] 4.4 超时结算自动化
- [x] 4.5 Safe MultiSend 终裁交易导出（排除撤销与未满窗口、每批 ≤10、以 Safe 为 from 逐笔模拟、operation=DELEGATECALL、nonce 失效重生成、命令模板）；扩展 `contracts/script/safe-exec.sh` 的 operation 参数（仅对 MultiSendCallOnly 允许 DELEGATECALL）并补测试
- [x] 4.6 后台 ERC-4361 登录、会话、白名单、审计
- [x] 4.7 测试：开市、余额不足、并发发送串行、（发送地址, nonce）唯一与替换归并、断线重发同一交易、判定、超时结算、终裁交易可被 safe-exec.sh 执行（anvil 2/3 Safe 夹具）、非白名单拒绝

## 5. 监控（solvency-monitoring）

- [x] 5.1 同区块 multicall 偿付检查与"未知"状态
- [x] 5.2 治理事件与运营健康检查（含调度心跳）
- [x] 5.3 告警表、合并冷却、可选 Telegram、后台告警列表与确认接口（审计）
- [x] 5.4 GitHub Actions 每小时外部心跳检查（状态接口 → Telegram 或创建 Issue）
- [x] 5.5 测试：每类告警触发与合并

## 6. 积分（points-engine）

- [x] 6.0 总分公式、整数取整与配置快照
- [x] 6.1 周窗口、索引水位检查、调度内补跑所有未结算周、幂等结算、规则版本
- [x] 6.2 交易量分（FIFO 10 分钟配对、部分配对、先抵消后封顶）
- [x] 6.3 持有分（FIFO 批次、成本-时间积分、区间截至 min(卖出, timestampEnd)、1 小时下限、转入成本 0、上限、仅正常终裁市场）
- [x] 6.4 邀请加成（门槛、下一周生效、持续 8 周、上限）
- [x] 6.5 测试：规范全部场景与边界

## 7. 徽章与用户写接口（badge-issuance、user-actions-api）

- [x] 7.1 资格规则与签名签发（15 分钟有效期、限流、已领取不签发）；anvil 上 KismetBadge 验证签名可领取
- [x] 7.2 用户签名消息校验（用途、chainId、nonce 一次性、过期）与限流、地区拦截
- [x] 7.3 邀请码生成与绑定（无交易记录、一次、不自邀、索引滞后 ≥30 分钟时 409、事后发现绑定前已有交易则作废）、条款同意记录（签名绑定条款版本与内容哈希）
- [x] 7.4 测试：重放拒绝、抢注拒绝、限流

## 8. 读 API（read-api）

- [x] 8.1 市场列表/详情/价格历史/最近成交（游标分页、上限）
- [x] 8.2 用户持仓/可领奖/成交/XP/邀请/徽章、排行榜
- [x] 8.3 系统状态、CDN 缓存头、限流、400/404
- [x] 8.4 服务端 RPC 代理（前端链上直读，带缓存与限流）
- [x] 8.5 共享契约包（zod 模式、TS 类型、OpenAPI）与契约测试；读接口与 RPC 代理内存令牌桶限流

## 9. 部署与上线

- [ ] 9.1 主持人：完成 GitHub 关联、校验已开通的 Production 与演练 Neon 库及环境变量。发布热钱包仅 Production，演练热钱包、演练徽章签名者、演练调度密钥及 Circle 测试凭据仅 `staging` 分支。部署后按 README 设置两条调度的启停状态。
- [x] 9.1 配置：`apps/web/vercel.json` 声明静态路径调度 `tick`（15 分钟）和 `tick-staging`（30 分钟），路由隔离 lane 并由 Next.js 输出 300 秒执行上限。
- [ ] 9.1a 主持人：生成演练热钱包与演练徽章签名者；用演练合约 DEFAULT_ADMIN 授予演练热钱包演练 Adaptor 的 CREATOR/RESOLVER、撤销发布热钱包在演练合约上的这两个角色、对演练 Badge 调用 `setSigner` 设为演练签名者；链上核对；Vercel 环境变量限定到 `staging` 分支
- [ ] 9.2 Preview：演练部署完整运行（开市、交易、判定、终裁导出与执行、超时结算），验证索引回补与读 API；实测 Neon 一周计算时用量
- [ ] 9.3 确认 Safe 已接受四项管理员移交（add-market-contracts 9.6）后，Production 启用运营交易；观察一周

## 10. 收尾

- [x] 10.1 `apps/web/README.md`：架构、环境变量、调度与新鲜度说明、运维与告警处置、备份
- [x] 10.2 GitHub Actions 每周导出不可重建数据并用 age 公钥加密后上传制品，提供恢复脚本，通过本地 PostgreSQL 与 age 加密恢复往返。
- [ ] 10.2a 主持人：设置 Production 直连备份 Secret，手动触发工作流取得制品，恢复到独立的空 Neon 分支数据库并校验。
- [x] 10.3 规范与实现逐场景核对

## 11. 真实 Arc RPC 本地端到端回归

- [x] 11.1 索引区块跨度自适应、日志时间回退和共享限流退避，覆盖回执、监控、运营读取和发送器
- [x] 11.2 服务端结构化错误日志及调度摘要，覆盖敏感信息脱敏
- [x] 11.3 监控按运行时私钥推导预期地址并补充本地端到端验证文档
