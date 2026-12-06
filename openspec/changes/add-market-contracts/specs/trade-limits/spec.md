## ADDED Requirements

### Requirement: 唯一交易入口
市场合约的买入与卖出函数 MUST 仅接受 Controller 注册的 KismetRouter 调用；`seed`（工厂）、`claim` 与 OT 转账不受此限制。

#### Scenario: 绕过 Router 买入被拒绝
- **WHEN** 用户直接调用市场合约的买入函数
- **THEN** 交易 revert

#### Scenario: 直接领奖不受影响
- **WHEN** 获胜者在终裁后直接调用市场合约领奖
- **THEN** 领奖成功

### Requirement: 单笔最低额与上限
KismetRouter SHALL 按含两项手续费的实付总额，对每笔买入执行最低额（测试网初值 1 USDC）与单笔上限（测试网初值 500 USDC），超出范围 MUST revert；参数可由治理调整。

#### Scenario: 低于最低额被拒绝
- **WHEN** 用户买入实付 0.5 USDC
- **THEN** 交易 revert

#### Scenario: 超过单笔上限被拒绝
- **WHEN** 用户单笔买入实付 600 USDC
- **THEN** 交易 revert

### Requirement: 付款人单市场累计上限
KismetRouter SHALL 以 msg.sender（付款人）为口径，记录其在每个市场的累计实付买入额；买入 MUST 要求 `receiver == msg.sender`；累计超过上限（测试网初值 2000 USDC）的买入 MUST revert；卖出按净回款扣减累计额，下限为 0。

#### Scenario: 累计超限被拒绝
- **WHEN** 付款人在同一市场已累计实付 1800 USDC，再买入实付 300 USDC
- **THEN** 交易 revert

#### Scenario: 指定他人为接收者被拒绝
- **WHEN** 付款人买入时把 receiver 设为其他地址
- **THEN** 交易 revert

#### Scenario: 同块独立交易逐笔累计
- **WHEN** 付款人在同一区块提交五笔独立交易，各实付 450 USDC
- **THEN** 前四笔成功（累计 1800），第五笔 revert（累计将达 2250）

#### Scenario: 批量调用超限整批回滚
- **WHEN** 付款人在同一批量调用（`allowFailure = false`）中包含五笔各实付 450 USDC 的买入
- **THEN** 整批 revert，累计额度保持不变

#### Scenario: 批量调用中失败的子调用不计额度
- **WHEN** 批量调用设置 `allowFailure = true`，其中一笔买入因超限失败
- **THEN** 失败的那笔不计入累计额度，其余成功子调用正常计入

#### Scenario: 升级 Router 实现后额度保留
- **WHEN** 付款人累计实付 1800 USDC 后 Router 实现被升级，再买入实付 300 USDC
- **THEN** 交易因累计上限 revert（累计额度未被清零）

#### Scenario: 卖出后额度恢复
- **WHEN** 付款人累计 2000 USDC 后卖出获得净回款 500 USDC，再买入实付 400 USDC
- **THEN** 买入成功

### Requirement: 滑点保护
买入 SHALL 支持最少获得 OT 数量，卖出 SHALL 支持最少回款金额；实际结果低于用户设定值时 MUST revert。

#### Scenario: 价格变动超出容忍
- **WHEN** 用户设定最少回款 10 USDC，而成交时回款为 9.5 USDC
- **THEN** 交易 revert

### Requirement: 卖出零回款保护
任何卖出入口计算出的净回款为 0 时 MUST revert，且 MUST 在烧毁 OT 之前检查。

#### Scenario: 极小额卖出
- **WHEN** 用户卖出的 OT 数量过小，回款取整后为 0
- **THEN** 交易 revert，用户 OT 余额不变

### Requirement: Router 事件携带用户地址
KismetRouter SHALL 为每笔买入与卖出发出包含用户地址、市场、结果、实付或回款、两项手续费的事件。

#### Scenario: 买入事件
- **WHEN** 用户经 Router 买入
- **THEN** 发出的事件中用户地址为该用户而非 Router
