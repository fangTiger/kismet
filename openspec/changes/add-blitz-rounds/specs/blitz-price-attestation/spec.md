## ADDED Requirements

### Requirement: 两源分钟价与证据归档
服务 SHALL 按 15 分钟调度归档 Coinbase 和 Kraken 的 USD 交易对分钟线。边界 `t` SHALL 使用 `[t−60s,t)` 的已收盘价，双源偏差在配置阈值内取均值，保留可复算的原始响应与证据哈希。

#### Scenario: 数据不足或来源不一致
- **WHEN** 任一来源缺少所需已收盘分钟线，或双源偏差超过阈值
- **THEN** 服务发布作废签名包

### Requirement: 唯一发布与 EIP-712 域
服务 SHALL 在边界至少经过 10 秒后，对每个部署域的每个边界以数据库唯一约束和锁先固定唯一规范负载再签名，Snapshot 与 VoidSnapshot 共用同一约束，并公开可重取的签名包。合约 SHALL 绑定名称、版本、链 ID 和合约地址，验证快照时间正好是 lock 和 close、价格在 `(0, priceUpperBound]`，并使用该轮固定签名者。

#### Scenario: 跨域重放或错误边界
- **WHEN** 提交其他链、其他合约或时间不等于所需边界的签名包
- **THEN** 结算回滚

#### Scenario: 并发与轮换
- **WHEN** 多个实例同时处理同一边界，且共享边界相邻轮的固定签名者不同
- **THEN** 两位签名者签同一个规范负载，同一签名者的重试返回已发布签名包

### Requirement: 签名快速作废
合约 SHALL 识别独立类型的 `VoidSnapshot` 并允许任何人提交。与签名时间和签名者匹配的待结算轮或尚无领取的结算轮 SHALL 切换为全额退款。

#### Scenario: 共享边界作废
- **WHEN** 有效 VoidSnapshot 对应一轮的 close 和相邻轮的 lock，且两轮签名者匹配
- **THEN** 两轮均进入不可逆退款，已开始领取的轮次保留裁决

### Requirement: 双签证明与隔离
合约 SHALL 接受同一合法边界且来自同一恢复地址的两份不同 Snapshot，或一对 Snapshot 与 VoidSnapshot。证据边界 SHALL 已达到 `t + settleMinDelay`。价格越界仍可用于证明签名冲突。合约 SHALL 按签名者及排序后的摘要对忽略重复证明。首次有效证据 SHALL 记录证明，首次隔离该签名者时 SHALL 发隔离事件。涉及该边界且固定该签名者的待结算轮与尚无赢家领取的结算轮 SHALL 作废。隔离的签名者 SHALL 无法用于后续收注、结算和主动签名作废。

#### Scenario: 先举证后领取
- **WHEN** 已结算轮尚无赢家领取，第三方提交两份冲突签名
- **THEN** 暂计费用撤回，相关用户可以全额退款

#### Scenario: 空边界与混合类型
- **WHEN** 同一签名者为一个合法边界签出 Snapshot 和 VoidSnapshot，且该边界没有符合条件的轮次
- **THEN** 合约证明冲突并隔离签名者

#### Scenario: 反序重复举证
- **WHEN** 同一签名者的同一对摘要被再次提交，即使两份 Snapshot 次序颠倒
- **THEN** 合约保持状态且不再发事件

#### Scenario: 已领取或正常轮换
- **WHEN** 关联轮已发生领取，或两份签名分别来自两位不同的签名者
- **THEN** 已领取轮的裁决保留，不同签名者的签名不能组成双签证明
