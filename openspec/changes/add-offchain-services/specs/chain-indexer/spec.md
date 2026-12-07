## ADDED Requirements

### Requirement: 增量索引与断点续传
索引器 SHALL 从数据库记录的"最后处理区块"之后开始，按可配置的固定区块跨度分段调用 `eth_getLogs`，解析 Controller、Market、KismetRouter、KismetAdaptor、DisputeRegistry、KismetBadge 的事件并写入数据库；每段写入成功后 MUST 在同一数据库事务中推进"最后处理区块"。首次运行 MUST 从部署记录的 `startBlock` 开始。

#### Scenario: 首次运行
- **WHEN** 数据库中没有索引进度
- **THEN** 索引器从部署记录的 startBlock 开始索引，并在每段成功后保存进度

#### Scenario: 中断后续传
- **WHEN** 索引在某一段写入中途失败
- **THEN** 该段事务回滚，下次运行从上次成功保存的区块之后继续，不丢失也不重复事件

### Requirement: 幂等去重
每条事件 MUST 以（链 ID, 区块号, 日志序号）为唯一键写入；重复处理同一区块范围 MUST 不产生重复记录或重复的派生数据（持仓、成交、累计量）。

#### Scenario: 重复处理同一范围
- **WHEN** 同一区块范围被处理两次
- **THEN** 数据库中的事件、成交与持仓与只处理一次时完全一致

### Requirement: 派生数据
索引器 SHALL 从事件派生：市场（题目、结果、开盘/截止时间、状态：交易中/已截止/已判定/已终裁/超时结算）、成交（用户地址取自 KismetBuy/KismetSell，含实付或净回款、协议费、集成费、OT 数量）、用户持仓（按结果的 OT 余额，含 ERC-6909 转账）、价格点（每笔成交后的边际价格或成交均价）、判定历史（含依据链接、改判次数、应急改判、撤销）、争议登记、领奖记录、徽章领取。

#### Scenario: 用户地址来自 Router 事件
- **WHEN** 用户经 KismetRouter 买入
- **THEN** 成交记录中的用户为 KismetBuy 事件中的用户地址，而非 Router 地址

#### Scenario: OT 转账更新持仓
- **WHEN** 用户之间直接转移 OT
- **THEN** 双方持仓同步更新

### Requirement: Arc 确定性终局与 RPC 容错
索引器 MUST 只处理已出块的区块（Arc 确定性终局，无需重组处理）；对 RPC 瞬时错误（-32601、连接中断、429、超时）MUST 有限次数指数退避重试，超过上限时本轮终止并记录告警，不推进进度。

#### Scenario: RPC 间歇失败
- **WHEN** 某段 `eth_getLogs` 第一次返回 -32601，重试后成功
- **THEN** 该段正常写入，进度推进

### Requirement: 索引延迟可观测
系统 SHALL 记录链上最新区块与最后处理区块的差值及最后成功时间，供监控与系统状态接口读取。

#### Scenario: 延迟超过阈值
- **WHEN** 最后成功索引距今超过 5 分钟
- **THEN** 监控产生"索引延迟"告警
