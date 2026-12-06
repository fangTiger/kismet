## ADDED Requirements

### Requirement: 唯一交易入口
市场合约 MUST 仅接受来自 KismetRouter 的买入与卖出调用；直接调用市场合约交易 MUST revert。

#### Scenario: 绕过 Router 被拒绝
- **WHEN** 用户直接调用市场合约的买入函数
- **THEN** 交易 revert

### Requirement: 单笔最低额与上限
KismetRouter SHALL 对每笔买入执行最低额（测试网初值 1 USDC）与单笔上限（测试网初值 500 USDC），超出范围 MUST revert；参数可由治理调整。

#### Scenario: 低于最低额被拒绝
- **WHEN** 用户买入 0.5 USDC
- **THEN** 交易 revert

#### Scenario: 超过单笔上限被拒绝
- **WHEN** 用户单笔买入 600 USDC
- **THEN** 交易 revert

### Requirement: 单地址单市场累计上限
KismetRouter SHALL 记录每个地址在每个市场的累计买入净额，超过上限（测试网初值 2000 USDC）的买入 MUST revert；卖出 SHALL 相应减少累计额。

#### Scenario: 累计超限被拒绝
- **WHEN** 用户在同一市场已累计买入 1800 USDC，再买入 300 USDC
- **THEN** 交易 revert

### Requirement: 滑点保护
买入 SHALL 支持最少获得 OT 数量，卖出 SHALL 支持最少回款金额；实际结果低于用户设定值时 MUST revert。

#### Scenario: 价格变动超出容忍
- **WHEN** 用户设定最少回款 10 USDC，而成交时回款为 9.5 USDC
- **THEN** 交易 revert

### Requirement: 卖出零回款保护
卖出计算出的 USDC 回款为 0 时，交易 MUST revert，不得烧毁用户 OT。

#### Scenario: 极小额卖出
- **WHEN** 用户卖出的 OT 数量过小，回款取整后为 0
- **THEN** 交易 revert，用户 OT 余额不变
