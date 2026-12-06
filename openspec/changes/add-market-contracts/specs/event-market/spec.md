## ADDED Requirements

### Requirement: 事件市场创建
系统 SHALL 允许通过 KismetAdaptor 创建事件市场：一个问题、至少 2 个结果（上限遵循 42 合约的结果位掩码限制，产品侧单题不超过 32 个结果）、交易截止时间、以 Arc 测试网 USDC 为抵押品，并为每个结果铸造对应的结果代币（OT）。创建时 MUST 同时下种子单，种子成本 MUST 不低于 `collateralSeedMin`（按 6 位小数配置）。

#### Scenario: 成功创建市场
- **WHEN** 持有开题角色的地址调用 KismetAdaptor 创建一个 3 结果、截止时间在未来的市场，并提供足额种子 USDC
- **THEN** 市场合约被部署并注册，3 个结果各自拥有 OT，种子 USDC 进入奖池，合约发出市场创建事件

#### Scenario: 种子不足被拒绝
- **WHEN** 创建市场时提供的种子成本低于 `collateralSeedMin`
- **THEN** 交易 revert，不创建任何市场

### Requirement: 联合曲线买入
用户 SHALL 能在交易截止前用 USDC 买入任一结果的 OT，价格由 PowerCurve 按该结果已铸造数量决定，买入越多价格越高；应付 USDC MUST 向上取整到 6 位小数精度。

#### Scenario: 买入后价格上升
- **WHEN** 用户连续两次买入同一结果的等量 OT
- **THEN** 第二次支付的 USDC 大于第一次，且用户 OT 余额等于两次买入之和

#### Scenario: 截止后不能买入
- **WHEN** 用户在交易截止时间之后尝试买入
- **THEN** 交易 revert

### Requirement: 卖出与赎回税
用户 SHALL 能在交易截止前卖出持有的 OT 换回 USDC，回款按曲线计算并扣除赎回税，MUST 向下取整到 6 位小数精度。

#### Scenario: 卖出获得回款
- **WHEN** 用户卖出部分持有的 OT
- **THEN** 用户收到大于 0 的 USDC，OT 余额相应减少，奖池减少相同的抵押金额

### Requirement: 手续费
每笔买入与卖出 SHALL 收取协议费 1% 与前端集成费 1%，分别转入协议金库与集成方地址；卖出时手续费 MUST 按扣除赎回税后的回款计算。

#### Scenario: 买入收取两项手续费
- **WHEN** 用户买入名义金额为 100 USDC 的 OT
- **THEN** 协议金库收到 1 USDC、集成方地址收到 1 USDC

### Requirement: 奖池结算与领奖
市场终裁后，系统 SHALL 将全部奖池按获胜结果的 OT 持有比例分配；获胜 OT 持有者 SHALL 能领取对应 USDC，非获胜 OT 领取额为 0；同一份 OT MUST 不能重复领取。

#### Scenario: 获胜者按比例领奖
- **WHEN** 市场终裁为结果 A，用户持有结果 A 全部 OT 的 25%
- **THEN** 用户领取到奖池的 25%（向下取整），其 OT 被销毁

#### Scenario: 重复领取被拒绝
- **WHEN** 用户领取后再次以同一 OT 领取
- **THEN** 交易 revert 或领取额为 0

### Requirement: 偿付不变量
在任何状态下，合约持有的 USDC MUST 大于等于所有未结算市场的总市值，且结算后的领奖总额 MUST 不超过该市场奖池。

#### Scenario: 随机交易序列后仍然偿付
- **WHEN** 对多个市场执行任意顺序的买入、卖出、判定、终裁与领奖
- **THEN** 不变量测试始终成立
