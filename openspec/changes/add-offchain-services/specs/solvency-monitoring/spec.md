## ADDED Requirements

### Requirement: 偿付不变量监控
监控任务 SHALL 每分钟对每个未全部领完的市场检查链上 `USDC.balanceOf(market) ≥ totalMarketCap`；不满足时 MUST 产生"严重"告警，并在告警中给出 GUARDIAN 暂停建议。

#### Scenario: 偿付不足
- **WHEN** 某市场 USDC 余额小于 totalMarketCap
- **THEN** 产生严重告警并推送

### Requirement: 运营健康监控
监控 SHALL 检查：热钱包 USDC 余额低于阈值、热钱包待确认交易超时、索引延迟超阈值、同一题目的改判或撤销、应急改判、Controller/Router/Adaptor/Badge 的名单外角色授予、KismetBadge 签名者变更。

#### Scenario: 名单外角色授予
- **WHEN** 索引到某合约向预期名单外地址授予角色
- **THEN** 产生严重告警

### Requirement: 告警存储与推送
告警 MUST 写入数据库（级别、类型、对象、详情、首次与最近发生时间、是否已确认），相同告警在冷却期内合并计数；若配置 Telegram Bot，严重与警告级别 MUST 推送；推送失败不影响告警入库。

#### Scenario: 重复告警合并
- **WHEN** 同一市场的偿付告警连续触发 3 次
- **THEN** 数据库中为一条告警、计数为 3，冷却期内仅推送一次
