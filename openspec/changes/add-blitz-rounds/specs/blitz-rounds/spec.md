## ADDED Requirements

### Requirement: 固定 UTC 轮次与下注窗口
合约 SHALL 按 `open = genesis + 60N`、`lock = open + 60`、`close = lock + 60` 推导轮次。构造时 `genesis` SHALL 为 UTC 整分钟，且 `genesis + period > block.timestamp`。下注 SHALL 只接受所传轮号与当前轮一致且时间处于 `[open, lock−2)` 的调用。

#### Scenario: 开盘与截止秒
- **WHEN** 用户在 open 或 lock 减 2 秒发起当前轮下注
- **THEN** open 接受下注，lock 减 2 秒拒绝下注

#### Scenario: 跨轮交易
- **WHEN** 预期轮次为 N 的交易在 N+1 开盘后上链
- **THEN** 合约拒绝下注

### Requirement: USDC 彩池与限额
合约 SHALL 以 6 位 ERC-20 USDC 接受三种结果的下注，限制单笔最低、单人合计、每结果单轮上限与总池上限。参数 `minBet` SHALL 至少为 10,000 最小单位。默认总池 1000 USDC，单结果 500 USDC。单结果上限 SHALL 小于总池上限，允许用户在任何结果追加下注，且已接受的下注不可撤销或重新分配。

#### Scenario: 用户跨结果累加
- **WHEN** 同一用户跨结果的累计金额刚好达到或超过上限
- **THEN** 达到上限的下注成功，超限下注回滚

#### Scenario: 单结果额度用尽
- **WHEN** 某结果已达到该轮快照中的单结果上限，总池仍有额度
- **THEN** 该结果拒绝追加，其他结果可在各自额度内继续下注

### Requirement: 判胜、派彩与余尘
合约 SHALL 通过交叉乘积选出涨幅最高的所有结果，在 `0 < W < T` 时一次计提整轮费用 `F`，每用户领取 `floor((T−F)×s/W)`。结算 SHALL 为常数开销，领取 SHALL 使用拉取并按用户固定公式计算。全部赢家领取时 SHALL 将余尘转入费用余额。每名赢家的派彩 SHALL 为正。

#### Scenario: 全跌或并列
- **WHEN** 三种资产均下跌，且两个结果同为最高比值
- **THEN** 两个结果均进入 winnerMask，用户的中奖本金合并后向下取整一次

#### Scenario: 领取顺序
- **WHEN** 同一轮的赢家以任意顺序领取
- **THEN** 各自到账金额和最终余尘一致，总派付不超过奖池

### Requirement: 领取等待期
构造参数 `claimDelay` SHALL 不可变，范围为 `[settleMinDelay, 1 天]`，Arc 测试网为 120 秒。赢家 SHALL 从 `close + claimDelay` 起领取。尾价签名边界从 `close + settleMinDelay` 起可举证，因此领取开始前的举证窗口 SHALL 至少为 `claimDelay − settleMinDelay`。

#### Scenario: 等待期内顺带领取
- **WHEN** 用户在等待期内调用 `settleAndClaim`，且该待决轮的价格结算有效
- **THEN** 结算完成，调用返回零，费用保持暂计，仍可提交 VoidSnapshot 或双签证据

#### Scenario: 批量领取含等待中赢家和可退款轮
- **WHEN** 一次 `claim` 同时包含派彩尚未开放的轮次与可退款轮
- **THEN** 等待中的轮次返回零且未标记为已领取，可退款轮按原额支付

### Requirement: 全额退款与幂等退出
合约 SHALL 对无人押中、赢家实押等于总池、作废及超时未结算轮免费退款。超时起点 SHALL 与结算窗口互斥，超时后任何人可标记退款，用户领取 SHALL 可自动转换。快照签名者被隔离的待结算轮 SHALL 立即具备退款资格，`markRefund`、`claim` 和 `settleAndClaim` 均可触发，无需等待超时或领取等待期。重复领取 SHALL 不产生二次支付。

#### Scenario: 结算窗口右端
- **WHEN** 待结算轮达到 `close+timeout`
- **THEN** 结算失败，领取可直接触发退款

#### Scenario: 已结算后顺带领取
- **WHEN** 派彩已开放，用户对已结算轮调用 `settleAndClaim`，且传入快照无效
- **THEN** 合约忽略快照并领取调用者有权获得的金额，重复调用返回零

### Requirement: 轮次与费用事件
无对手盘的轮次 SHALL 直接发出 `RoundVoided(NoCounterparty)`。`FeesReleased` SHALL 记录派彩首次领取所释放的费用及最后一位赢家领取时所释放的非零余尘。两者均 SHALL 在该笔 `Claimed` 前发出。

#### Scenario: 结算后作废
- **WHEN** 已发出 `RoundSettled` 的轮次在赢家开始领取前被有效举证作废
- **THEN** 后续 `RoundVoided` 将索引状态更新为退款并冲正原结算贡献
