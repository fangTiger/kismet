## ADDED Requirements

### Requirement: 两阶段增量索引与断点续传
索引器 SHALL 从数据库记录的"最后处理区块"之后开始，按可配置的区块跨度分段处理（默认和最大均为 10000 块）；每段 MUST 分两阶段：先查询 Controller 代理在该段的 `CreateNewMarket` 日志，把新市场加入已知市场集合；再查询该段内"已知市场 ∪ 新市场"以及 Controller、KismetRouter、KismetAdaptor、FTDisputeRegistry、KismetBadge、两个 ProxyAdmin 的日志（同一开市交易内的种子日志不得遗漏）。RPC 拉取 MUST 在数据库事务之外完成；写入时在单个事务内用事务级锁重读游标、写入原始事件与派生数据并推进游标，同时提交。首次运行 MUST 从部署记录的 `startBlock` 开始。

#### Scenario: 同段内新建市场的种子日志
- **WHEN** 某段内既有 `CreateNewMarket`，又有该新市场的种子 `MintSwapV2` 与 ERC-6909 `Transfer`
- **THEN** 新市场与其种子仓位都被索引

#### Scenario: 中断后续传
- **WHEN** 写入事务失败或函数超时
- **THEN** 游标不推进，下次从上次成功提交的区块之后继续，不丢失也不重复

#### Scenario: 节点拒绝日志区块跨度
- **WHEN** 任一阶段的日志请求返回区块跨度或结果范围过大的错误
- **THEN** 索引器 SHALL 二分待处理段并按序重试，最小跨度为一块。每个子段成功写入后才提交其游标；单块仍被拒绝时保留上次已提交游标并记录告警

#### Scenario: 日志时间与段尾时间
- **WHEN** 节点返回的部分或全部日志含有 `blockTimestamp`
- **THEN** 索引器 SHALL 使用已有的日志时间，仅为缺少时间的日志区块查询区块，段尾 SHALL 单独读取一次并用于游标

### Requirement: 幂等与有序
每条事件 MUST 以（链 ID, 交易哈希, 日志序号）为唯一键；派生更新 MUST 按（区块号, 交易序号, 日志序号）顺序应用；重复处理同一范围 MUST 不改变任何派生结果。

#### Scenario: 重复处理同一范围
- **WHEN** 同一区块范围被处理两次
- **THEN** 事件、成交、持仓、价格点、判定历史与只处理一次时完全一致

### Requirement: 事件到数据的映射
索引器 SHALL 按以下口径派生数据：
- 持仓与供应：**只由** Market 的 ERC-6909 `Transfer` 推导（`from` 或 `to` 为零地址即铸造或销毁），不得再叠加 MintSwap、RedeemSwap 或 ClaimPayout，避免重复计数。
- 奖池：由 `MintSwapV2` / `RedeemSwapV2` / `ClaimPayout` 中的抵押金额变化推导；另索引 Arc USDC（ERC-20 接口 `0x3600…0000`）中 `from` 或 `to` 为已知市场的 `Transfer`，仅用于分类与对账、不重复计入奖池：与同交易内 Mint/Redeem/Claim 事件金额匹配的转账视为已计账；领奖交易中转入 treasury 且该市场获胜供应为 0 的转账记为"零供应清池"（奖池归零）；未经 Router 或种子路径直接转入市场的记为"外部转入"（不属于奖池）；`skim` 转出记为"清扫"（不属于奖池）；并定期核对 `USDC 余额 − totalMarketCap = 外部转入 − 清扫`。
- 用户成交：取 `KismetBuy` / `KismetSell` 中的用户地址、实付或净回款、协议费、集成费与 OT 数量（Market 事件中的 caller 是 Router，不作为用户）。
- 领奖：`ClaimPayout` 经 Router 发出时 caller 为 Router，领奖人 MUST 由同一交易内"用户 → Router"的 ERC-6909 `Transfer` 关联得到，收款人取 `ClaimPayout` 的 receiver；不得使用 `tx.from`（智能账户交易的 `tx.from` 可能是 bundler）。
- 判定：Controller `Resolve` 的新答案为 0 表示撤销；同一交易内的 Adaptor `Resolved` / `EmergencyResolved` 提供依据链接与类型；`TimeoutSettled` 与 `Finalise` 合并为超时结算。
- 争议：取自 FTDisputeRegistry；徽章：取自 KismetBadge `BadgeClaimed`。
- 治理：索引 `RoleGranted`、`RoleRevoked`、`Upgraded`、`AdminChanged`、ProxyAdmin `OwnershipTransferred`、`DefaultAdminTransferScheduled`、`Paused`/`Unpaused`、`TradeLimitsSet`、`IntegratorConfigSet`、`SetTreasury`、`RouterSet`、`AdaptorSet`、徽章签名者变更等事件，供监控使用（具体事件名以 `contracts/EVENTS.md` 与 ABI 为准）。

#### Scenario: 经 Router 领奖的归属
- **WHEN** 用户经 `claimAllSimple` 领奖
- **THEN** 领奖记录的领奖人为该用户（由同交易内用户到 Router 的 OT 转账关联），而非 Router

#### Scenario: 撤销判定
- **WHEN** Controller 发出新答案为 0 的 `Resolve`
- **THEN** 市场判定状态回到未判定，判定历史记录一次撤销

#### Scenario: 按索引游标对账
- **WHEN** 调度进入监控阶段且存在已提交的索引游标
- **THEN** 系统 SHALL 对该水位的未结清市场读取 USDC 余额与 `totalMarketCap`，并与截至该区块所索引的外部转入减清扫核对

### Requirement: 价格点由供应量计算
价格点 SHALL 由成交后的结果供应量（由 Transfer 推导）按 PowerCurve 的不可变参数离线计算边际价格（与合约 `calMarginalPrice` 同一公式，测试以链上 `simMarginalPrice(supply)` 校验）；MUST NOT 在回补时调用依赖当前状态的视图函数作为历史价格。

#### Scenario: 回补历史价格
- **WHEN** 索引器回补一周前的成交
- **THEN** 价格点等于按当时供应量计算的边际价格

### Requirement: 回执即时入库（推进有序索引）
系统 SHALL 提供接口接收交易哈希：服务端读取回执并校验交易成功且涉及 Kismet 合约后，在租约锁内**把有序索引从当前游标推进到该回执所在区块**（与定时索引同一逻辑，派生数据始终按序生成）；若租约被占用或游标与该区块的差距超过上限（配置项，默认 5,000 个区块），则把交易哈希写入待处理队列并返回 202，由下一次调度处理。接口 MUST 限流，非 Kismet 交易返回 400。

#### Scenario: 交易后即时可见（200）
- **WHEN** 前端在买入确认后提交交易哈希，租约可用、游标距该区块在上限内，且在函数时间预算内推进到了该区块
- **THEN** 接口返回 200 与已索引到的区块号，成交与持仓已写入且与按序索引一致；前端随后以该区块号作为 `minBlock` 参数请求用户相关读接口，服务端在游标 ≥ minBlock 时返回不经 CDN 缓存的最新数据

#### Scenario: 推进超时（202）
- **WHEN** 在函数时间预算内未能推进到该回执区块
- **THEN** 已完成的段正常提交，交易哈希入队并返回 202

#### Scenario: 202 之后的刷新
- **WHEN** 前端收到 202
- **THEN** 前端按交易哈希轮询处理状态接口（返回 queued/indexed 与已索引区块号），变为 indexed 后以该区块号作为 minBlock 刷新用户相关数据；轮询最长 30 分钟，之后停止并保持链上直读

#### Scenario: 租约被占用（202）
- **WHEN** 提交时租约正被调度任务占用
- **THEN** 接口返回 202，交易哈希入队；前端提示"已提交，列表稍后更新"，持仓与余额继续以链上直读为准

#### Scenario: 差距过大
- **WHEN** 游标落后该回执区块超过上限
- **THEN** 接口返回 202，交易哈希进入队列，由调度按序补齐后可见

### Requirement: RPC 容错与延迟可观测
索引器对 RPC 瞬时错误（如 -32601、连接中断、超时）MUST 有限次数指数退避重试，并支持主备 RPC。429、-32005（节点限流）及限流文案 SHALL 在时间预算内从约 1 秒起指数退避并带抖动，等待上限约 8 秒。重试用尽时保留最后已提交游标并记录告警；调度预算耗尽时从已提交水位续跑。系统 SHALL 记录链上最新区块、最后处理区块与最后成功时间。

#### Scenario: 延迟超过阈值
- **WHEN** 最后成功索引距今超过 45 分钟（调度周期 15 分钟的 3 倍）
- **THEN** 监控产生"索引延迟"告警

#### Scenario: 索引告警合并与推送
- **WHEN** 索引 RPC 重试用尽或检查发现索引延迟
- **THEN** 系统 SHALL 使用统一告警通道记录、合并告警，并按冷却周期及 Telegram 配置推送

### Requirement: 调度索引租约等待
调度索引与回执即时入库共享租约。持有期 SHALL 覆盖本轮索引的剩余时间预算。调度 SHALL 在索引阶段的预算内等待并重试占用的租约，等待时间默认 15 秒，可在 10 至 20 秒内配置。

#### Scenario: 等待后取得索引租约
- **WHEN** 回执入库请求在配置的等待时间内释放索引租约
- **THEN** 调度 SHALL 取得租约后执行索引步骤

#### Scenario: 索引租约仍被占用
- **WHEN** 等待期结束时索引租约仍不可用
- **THEN** 调度 SHALL 将索引步骤标为租约占用并跳过，继续后续步骤，其他步骤均成功时更新最近成功调度时间
