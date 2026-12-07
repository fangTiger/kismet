## ADDED Requirements

### Requirement: 链上实时报价
买入面板 SHALL 按用户输入的 USDC 预算，以与 KismetRouter `buyWithCollateral` 相同的口径（预算先扣集成费，集成费率读 `integratorConfig()`）经 eth_call 计算可得 OT（tick 整数倍）、预计实付、平均价格、价格影响、协议费与集成费；卖出面板 SHALL 按 OT 数量（向下取整到 tick）计算净回款与两项费用；报价在输入变化或每 5 秒刷新并标注报价时间。

#### Scenario: 买入报价
- **WHEN** 用户输入 10 USDC 买入结果 A
- **THEN** 面板显示预计获得 OT、预计实付（可能小于 10）、平均价格、两项手续费与价格影响

#### Scenario: 全部卖出取整
- **WHEN** 用户持有 3.005 OT 而 tick 为 0.01 并点击"全部卖出"
- **THEN** 卖出数量为 3.00 OT

### Requirement: 滑点与限额
用户 SHALL 能设置滑点（默认 1%，可选 0.5%/1%/3%/自定义），据此设置最少获得 OT 或最少净回款；提交前 MUST 校验 Router 限额：单笔最低额以**预计实付**比较、单笔上限、单市场剩余额度 = `maxPerMarket − cumulativePaid(user, market)`（链上读取；卖出按净回款恢复额度），超限时禁止提交并说明。

#### Scenario: 超过剩余额度
- **WHEN** 买入预计实付超过剩余额度
- **THEN** 提交按钮禁用，提示剩余可买额度

### Requirement: 按需授权与交易执行
买入前若 USDC 授权不足，系统 SHALL 只授权本笔预算金额；卖出前对该结果 OT 以 ERC-6909 `approve(router, id, amount)` 授权本笔数量；交易 MUST 使用显式 EIP-1559 小费；界面显示"授权中/确认中/成功/失败"状态与浏览器链接；确认后提交交易哈希到回执入库接口（200 时以返回区块号刷新用户数据；202 时轮询处理状态，期间以链上直读为准）；失败时显示可读原因（滑点、限额、截止、暂停、余额不足、网络错误），网络瞬时错误时只查询回执，不重复发送。

#### Scenario: 滑点失败
- **WHEN** 交易因价格变动超过滑点被回滚
- **THEN** 页面提示"价格已变化，请重新报价"，不自动重新提交

### Requirement: 用户主动触发
每笔链上交易 MUST 由用户在界面上主动点击触发；系统 MUST NOT 在后台静默签名或批量代签；Circle 钱包的确认界面保持开启。

#### Scenario: 无静默签名
- **WHEN** 用户未点击确认
- **THEN** 不产生任何签名请求或链上交易
