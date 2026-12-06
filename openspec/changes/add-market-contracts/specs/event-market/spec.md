## ADDED Requirements

### Requirement: 事件市场创建
系统 SHALL 仅允许通过 KismetAdaptor 创建事件市场：一个问题、2~32 个结果、交易截止时间、以 Arc 测试网 USDC（6 位小数）为抵押品，题目 oracle 固定为 KismetAdaptor。创建时 MUST 同时经工厂 `seed` 路径下种子单，种子成本 MUST 不低于 `collateralSeedMin`，种子 OT 归 treasury。同标题题目已存在时 MUST revert。开市后 MUST 不可修改截止时间或增加结果：Controller 的 `modifyTimestampEnd` / `addOutcomes` 仅题目创建者可调，而创建者固定为 KismetAdaptor，KismetAdaptor MUST 不提供调用这两个函数的入口。

#### Scenario: 成功创建市场
- **WHEN** 开题角色经 KismetAdaptor 创建一个 3 结果、截止时间在未来的市场并提供足额种子
- **THEN** 市场被部署并注册，oracle 为 KismetAdaptor，种子 USDC 进入奖池，treasury 持有各结果种子 OT，发出市场创建事件

#### Scenario: 结果数超限被拒绝
- **WHEN** 创建 33 个结果或 1 个结果的市场
- **THEN** 交易 revert

#### Scenario: 种子不足被拒绝
- **WHEN** 种子成本低于 `collateralSeedMin`
- **THEN** 交易 revert，不创建市场

#### Scenario: 重复标题被拒绝
- **WHEN** 以已存在题目的相同标题再次创建
- **THEN** 交易 revert

### Requirement: 联合曲线买入
用户 SHALL 能在交易截止前经 KismetRouter 用 USDC 买入任一结果的 OT，OT 数量 MUST 为曲线 `tick` 的整数倍（否则 revert），价格由 PowerCurve 按该结果已铸造数量决定；应付 USDC MUST 向上取整到 6 位小数。交易截止时刻本身及之后 MUST 不可买入。

#### Scenario: 买入后边际价格不下降
- **WHEN** 用户连续两次买入同一结果的等量 OT
- **THEN** 第二次支付的 USDC 不少于第一次，用户 OT 余额等于两次之和

#### Scenario: 大额买入抬高价格
- **WHEN** 用户先买入数量 q 的 OT（q 为 tick 整数倍且实付不低于最低额），随后其他地址在限额允许范围内（可分多笔、多地址）累计买入大量同结果 OT，用户再买入相同数量 q（q 的取值须保证两次买入的实付均不超过单笔上限，且用户在该市场的累计实付不超过单市场上限）
- **THEN** 用户第二次支付的 USDC 严格大于第一次

#### Scenario: 非 tick 整数倍被拒绝
- **WHEN** 用户买入的 OT 数量不是 `tick` 的整数倍
- **THEN** 交易 revert

#### Scenario: 截止时刻不能买入
- **WHEN** 用户在 `block.timestamp == timestampEnd` 时买入
- **THEN** 交易 revert

### Requirement: 卖出与赎回税
用户 SHALL 能在交易截止前经 KismetRouter 卖出 OT 换回 USDC，卖出的 OT 数量 MUST 为曲线 `tick` 的整数倍（否则 revert），回款按曲线计算并扣除赎回税，MUST 向下取整到 6 位小数；奖池减少额 MUST 等于用户净回款 + 集成费 + 协议费。

#### Scenario: 卖出非 tick 整数倍被拒绝
- **WHEN** 用户卖出的 OT 数量不是 `tick` 的整数倍
- **THEN** 交易 revert

#### Scenario: 卖出获得回款
- **WHEN** 用户卖出部分持有的 OT
- **THEN** 用户收到大于 0 的 USDC，OT 余额相应减少，奖池减少「用户净回款 + 集成费 + 协议费」

### Requirement: 固定手续费
每笔交易 SHALL 收取协议费与集成费，费率与收款地址由合约配置，MUST 不接受调用者传入。协议费率默认 1%（Controller `feeRateDefault`），仅 OPERATOR（高权限持有方）可对单个市场覆盖；集成费率 100 bps 由 DEFAULT_ADMIN 配置。取整遵循 42 实现：协议费按 PowerMath 公式（在 18 位精度计算后再缩放到 6 位），测试以 42 公式期望值断言；集成费按 Integrator 库计算：两种买入方式与按 OT 数量卖出均向下取整，「指定回款金额卖出」路径仅在由目标净额反推所需 OT 数量时向上取整，实际收取的集成费仍向下取整，测试以库公式期望值断言。设协议费率为 r_p（默认 1%，可被 OPERATOR 按市场覆盖）、集成费率为 r_i（100 bps）：买入以曲线成本 C 为基数，协议费 = r_p × C 转入 treasury，集成费 = r_i × (C + 协议费) 转入集成方地址；卖出时协议费以扣除赎回税后的回款为基数，集成费以扣除协议费后的回款为基数。开市种子单同样计收协议费。

#### Scenario: 买入收取两项手续费
- **WHEN** 在默认费率（r_p = 1%、r_i = 100 bps）下用户买入，曲线成本为 100 USDC
- **THEN** treasury 收到 1 USDC，集成方地址收到 1.01 USDC，用户总支付 102.01 USDC

#### Scenario: 调用者无法改变集成费
- **WHEN** 检查 KismetRouter 的买入与卖出函数签名
- **THEN** 不存在集成方地址或费率参数，每笔交易的集成费均按合约配置收取

### Requirement: 奖池结算与领奖
市场终裁后，系统 SHALL 按 42 的滚动兑付规则分配奖池：每次领取额 = 领取时剩余奖池 × 领取者获胜 OT ÷ 剩余获胜供应（向下取整），因此同等持仓的领取额可能相差取整级别；若获胜结果的剩余供应为 0（无人持有获胜 OT），领奖时奖池按 42 实现转入 treasury；获胜 OT 持有者 SHALL 能领取对应 USDC，非获胜 OT 领取额为 0；领取时 OT 被销毁，同一份 OT 重复领取 MUST revert（经 Router `claimAllSimple` 在已无持仓时返回 0，不视为重复领取）；最后一位领取者获得剩余余数。

#### Scenario: 获胜者按比例领奖
- **WHEN** 市场终裁为结果 A，用户持有结果 A 全部 OT 的 25%，且为第一位领取者
- **THEN** 用户领取额等于奖池 × 25% 向下取整，其 OT 被销毁

#### Scenario: 重复领取被拒绝
- **WHEN** 用户领取后再次以同一 OT 领取
- **THEN** 交易 revert

#### Scenario: 等额持仓的滚动兑付
- **WHEN** 奖池为 10 个最小单位，4 名持有者各持相同数量获胜 OT 依次领取
- **THEN** 各自领取额按滚动规则计算（例如 2、2、3、3），合计等于 10

#### Scenario: 最后领取者拿走余数
- **WHEN** 所有获胜 OT 持有者依次领取
- **THEN** 市场 `totalMarketCap` 归零；在没有外部直接转入 USDC 的情况下，市场 USDC 余额也归零

### Requirement: 逐市场偿付不变量
任何状态下，每个市场 MUST 满足 `USDC 余额 ≥ totalMarketCap`；终裁后该市场领奖总额 MUST 不超过奖池。

#### Scenario: 随机操作序列后仍然偿付
- **WHEN** 对多个市场执行任意顺序的买入、卖出、判定、改判、终裁、超时结算与领奖
- **THEN** 每个市场的不变量始终成立
