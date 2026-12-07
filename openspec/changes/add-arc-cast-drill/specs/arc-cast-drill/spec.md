## ADDED Requirements

### Requirement: Safe 双签操作

工具 SHALL 以 Safe 当前 nonce 计算交易哈希，使用两个不同所有者的原始 ECDSA 签名，按所有者地址排序后由指定执行者广播。私钥仅由调用方通过环境变量提供。

#### Scenario: 仅签名

- **WHEN** 指定 `--dry-run`
- **THEN** 输出 Safe 交易哈希和签名，并保持 Safe nonce 不变。

#### Scenario: 验证执行结果

- **WHEN** 外层交易取得回执
- **THEN** 只有回执成功且目标 Safe 为同一 Safe 交易哈希发出 `ExecutionSuccess` 才返回成功，`ExecutionFailure` 返回错误。

### Requirement: 三阶段市场演练

演练 SHALL 使用 Cast 进行所有链上执行，并将演练交易哈希和市场地址保存至同一链的状态 JSON。

#### Scenario: 开市和交易

- **WHEN** 主持人在开盘前运行阶段 1 并在开盘后再次运行
- **THEN** 热钱包以各自截止时间开两个市场，脚本从 Controller 回执提取市场，交易者在每个市场通过 Router 买入及卖出一笔。

#### Scenario: 常规判定和终裁

- **WHEN** 常规市场截止后运行阶段 2，再在争议期结束后运行阶段 3
- **THEN** 热钱包提交带证据的判定，Safe 终裁，交易者通过 Router 领奖。

#### Scenario: 超时结算和领奖

- **WHEN** 超时市场截止满合约规定的七天后运行阶段 3
- **THEN** 交易者触发无权限要求的超时结算，再通过 Router 领奖。

#### Scenario: 中断后续跑

- **WHEN** 操作者以同一配置重新运行阶段
- **THEN** 脚本核对待处理回执并跳过已经完成的链上步骤，保留原有交易哈希。

### Requirement: 瞬时 RPC 错误恢复

Safe 双签工具与市场演练 SHALL 对 Cast 调用的瞬时错误执行有限次指数退避。发送交易前 SHALL 保存待确认交易，重复尝试前 SHALL 核对原交易和发送账户 nonce。

#### Scenario: 瞬时查询失败

- **WHEN** Cast 查询遇到 RPC `-32601`、连接中断、TLS EOF 或 HTTP 429
- **THEN** 脚本在有限次数内退避重试，同一查询的确定性失败直接返回。

#### Scenario: 广播返回错误且交易已上链

- **WHEN** RPC 在接收交易后返回瞬时错误
- **THEN** 脚本先通过已知哈希或交易 nonce 找回原交易，核对目标和交易内容，复用已上链回执。

#### Scenario: 原交易仍待确认

- **WHEN** 发送账户 nonce 显示原交易仍在待确认队列
- **THEN** 脚本继续等待或保留待确认记录以供续跑。
