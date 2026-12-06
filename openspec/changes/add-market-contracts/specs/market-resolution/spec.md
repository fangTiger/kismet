## ADDED Requirements

### Requirement: 判定须在市场结束后
持有判定角色的地址 SHALL 能提交判定结果与依据链接，但 MUST 仅在交易截止时间之后提交；提交时记录判定时间 `resolvedAt`。

#### Scenario: 截止前判定被拒绝
- **WHEN** 判定角色在交易截止时间之前调用判定
- **THEN** 交易 revert

#### Scenario: 截止后成功判定
- **WHEN** 判定角色在截止时间之后提交结果 A 与依据链接
- **THEN** 市场进入"已判定"状态，记录 `resolvedAt` 与依据，发出判定事件

### Requirement: 链上强制 24 小时争议窗口
终裁 MUST 仅在 `resolvedAt + 24 小时` 之后执行；终裁前不得领奖。

#### Scenario: 窗口内终裁被拒绝
- **WHEN** 终裁角色在判定后 23 小时调用终裁
- **THEN** 交易 revert

#### Scenario: 窗口后终裁成功
- **WHEN** 终裁角色在判定满 24 小时后调用终裁
- **THEN** 市场进入"已终裁"状态，开放领奖

### Requirement: 判定更正与窗口重计
在终裁之前，判定角色 SHALL 能撤销并重新提交判定；重新提交后 `resolvedAt` MUST 重置，24 小时窗口重新计算。

#### Scenario: 更正后重新计时
- **WHEN** 判定为 A 后 20 小时更正为 B
- **THEN** 终裁最早可在更正时刻 + 24 小时执行

### Requirement: 争议登记
任何地址 SHALL 能在终裁前通过 DisputeRegistry 为某市场登记争议（建议结果与依据），登记 MUST 记录在链上并发出事件；登记本身不改变判定状态。

#### Scenario: 用户登记争议
- **WHEN** 用户在争议窗口内登记争议并提交依据
- **THEN** 争议被记录并可按市场查询，市场判定状态不变

### Requirement: 超时结算
若交易截止后 7 天仍未判定，任何地址 SHALL 能触发超时结算：市场按"全部结果获胜"结算，各结果 OT 持有者按持有比例分回奖池；该结算 MUST 不是按原价退款。

#### Scenario: 超时触发结算
- **WHEN** 市场截止已过 7 天且未判定，任意地址调用超时结算
- **THEN** 市场终裁为"全部结果获胜"，持有者可按 OT 比例领取

#### Scenario: 未到期不能触发
- **WHEN** 截止后 6 天调用超时结算
- **THEN** 交易 revert
