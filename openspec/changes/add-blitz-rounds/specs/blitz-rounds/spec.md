## ADDED Requirements

### Requirement: 固定 UTC 轮次与下注窗口
合约 SHALL 按 `open = genesis + 60N`、`lock = open + 60`、`close = lock + 60` 推导轮次。下注 SHALL 只接受所传轮号与当前轮一致且时间处于 `[open, lock−2)` 的调用。

#### Scenario: 开盘与截止秒
- **WHEN** 用户在 open 或 lock 减 2 秒发起当前轮下注
- **THEN** open 接受下注，lock 减 2 秒拒绝下注

#### Scenario: 跨轮交易
- **WHEN** 预期轮次为 N 的交易在 N+1 开盘后上链
- **THEN** 合约拒绝下注

### Requirement: USDC 彩池与限额
合约 SHALL 以 6 位 ERC-20 USDC 接受三种结果的下注，限制单笔最低、单人合计与总池上限，允许用户在任何结果追加下注，且已接受的下注不可撤销或重新分配。

#### Scenario: 用户跨结果累加
- **WHEN** 同一用户跨结果的累计金额刚好达到或超过上限
- **THEN** 达到上限的下注成功，超限下注回滚

### Requirement: 判胜、派彩与余尘
合约 SHALL 通过交叉乘积选出涨幅最高的所有结果，在 `0 < W < T` 时一次计提整轮费用 `F`，每用户领取 `floor((T−F)×s/W)`。结算 SHALL 为常数开销，领取 SHALL 使用拉取并按用户固定公式计算。全部赢家领取时 SHALL 将余尘转入费用余额。

#### Scenario: 全跌或并列
- **WHEN** 三种资产均下跌，且两个结果同为最高比值
- **THEN** 两个结果均进入 winnerMask，用户的中奖本金合并后向下取整一次

#### Scenario: 领取顺序
- **WHEN** 同一轮的赢家以任意顺序领取
- **THEN** 各自到账金额和最终余尘一致，总派付不超过奖池

### Requirement: 全额退款与幂等退出
合约 SHALL 对无人押中、赢家实押等于总池、作废及超时未结算轮免费退款。超时起点 SHALL 与结算窗口互斥，超时后任何人可标记退款，用户领取 SHALL 可自动转换。重复领取 SHALL 不产生二次支付。

#### Scenario: 结算窗口右端
- **WHEN** 待结算轮达到 `close+timeout`
- **THEN** 结算失败，领取可直接触发退款

#### Scenario: 已结算后顺带领取
- **WHEN** 用户对已结算轮调用 `settleAndClaim`，且传入快照无效
- **THEN** 合约忽略快照并领取调用者有权获得的金额，重复调用返回零
