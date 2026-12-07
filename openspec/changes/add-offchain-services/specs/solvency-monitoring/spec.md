## ADDED Requirements

### Requirement: 偿付不变量监控
调度任务 SHALL 在同一区块高度（multicall）读取每个未全部领完市场的 `USDC.balanceOf(market)` 与 `totalMarketCap`；余额小于 totalMarketCap 时 MUST 产生"严重"告警并给出 GUARDIAN 暂停建议；RPC 读取失败 MUST 记为"未知"状态告警，而非视为正常。

#### Scenario: 偿付不足
- **WHEN** 某市场 USDC 余额小于 totalMarketCap
- **THEN** 产生严重告警并推送

#### Scenario: RPC 失败
- **WHEN** 偿付读取因 RPC 错误失败
- **THEN** 产生"偿付状态未知"告警

#### Scenario: USDC 对账有差额
- **WHEN** 未结清市场在索引游标区块的 USDC 余额减奖池不等于累计外部转入减清扫
- **THEN** 系统 SHALL 通过统一告警通道报告市场地址、游标区块和两侧的有符号差额

#### Scenario: USDC 对账读取失败
- **WHEN** 监控无法读取游标区块的市场 USDC 余额或奖池
- **THEN** 系统 SHALL 通过统一告警通道记录该市场在该区块的对账状态未知

### Requirement: 治理与运营健康监控
监控 SHALL 基于索引的治理事件与链上状态检查：名单外角色授予、实现升级（Upgraded）、代理管理员变更、ProxyAdmin 所有权转移、DEFAULT_ADMIN 移交计划、暂停与恢复、Router 限额与集成方变更、treasury 变更、Router/Adaptor 注册变更、徽章签名者变更、同一题目的改判/撤销/应急改判；以及热钱包余额低于阈值、待确认交易超时、索引延迟超阈值、调度心跳缺失（上次成功调度距今超过 45 分钟）。心跳缺失 MUST 由独立于 Vercel 调度的外部检查发现：GitHub Actions 每小时调用系统状态接口，超时则通过 Telegram（如已配置）推送或在仓库创建 Issue（零成本）。

#### Scenario: 实现被升级
- **WHEN** 索引到 Controller 代理的 Upgraded 事件
- **THEN** 产生严重告警，包含新实现地址

### Requirement: 告警存储与推送
告警 MUST 写入数据库（级别、类型、对象、详情、首次与最近发生时间、次数、是否已确认），相同告警在冷却期内合并；后台 SHALL 提供告警列表与"确认告警"写接口（白名单登录、写审计）；若配置 Telegram Bot，严重与警告级别 MUST 推送；推送失败不影响入库。

#### Scenario: 重复告警合并
- **WHEN** 同一市场的偿付告警连续触发 3 次
- **THEN** 数据库中为一条告警、计数为 3，冷却期内仅推送一次

#### Scenario: 已确认告警复发
- **WHEN** 已确认告警再次触发并合并到原告警
- **THEN** 系统 SHALL 清空确认时间和确认人，使其重新出现在未确认列表，推送仍遵守原冷却周期
