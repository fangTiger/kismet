## ADDED Requirements

### Requirement: 题库
系统 SHALL 维护题库：标题（中英）、2~32 个结果名称（中英）、分类、开盘时间、截止时间、判定依据要求、种子 OT 数量与种子支出上限、状态（草稿/待开市/已开市/失败）。题目标题 MUST 在题库内唯一，并与链上 `titleUsed` 保持一致校验。

#### Scenario: 录入题目
- **WHEN** 运营在后台录入一个 3 结果的题目并设为待开市
- **THEN** 题库保存该题，状态为待开市

#### Scenario: 标题重复
- **WHEN** 录入的标题与题库或链上已用标题重复
- **THEN** 系统拒绝保存并提示

### Requirement: 按计划开市
定时任务 SHALL 在题目开盘时间前的可配置提前量内，由热钱包授权 USDC 并经 KismetAdaptor `createMarket` 开市（种子数量与支出上限取自题库），并从回执解析市场地址与 questionId 写回题库；开市交易 MUST 使用显式 EIP-1559 小费，发送前检查热钱包无待确认交易。

#### Scenario: 到点开市
- **WHEN** 题目进入开市窗口且热钱包余额充足
- **THEN** 链上创建市场，题库记录市场地址、questionId 与交易哈希

#### Scenario: 余额不足
- **WHEN** 热钱包 USDC 不足以支付种子与 gas
- **THEN** 不发送交易，题目保持待开市，产生告警

### Requirement: 判定录入与提交
截止后，运营 SHALL 在后台为市场选择获胜结果并填写依据链接；系统由热钱包提交 `resolve`，记录交易哈希、判定时间与改判次数；改判与撤销 MUST 经后台二次确认，并在改判次数已用尽时禁止撤销（与合约一致）。

#### Scenario: 提交判定
- **WHEN** 运营为已截止市场选择结果 A 并填写依据
- **THEN** 链上判定成功，市场状态变为已判定，记录依据与争议窗口截止时间

### Requirement: Safe 终裁交易准备
争议窗口结束后，系统 SHALL 为每个待终裁市场生成 Safe 交易（目标 KismetAdaptor、`finalise(questionId)` calldata、当前 Safe nonce 下的 safeTxHash），在后台展示并可导出给 Safe owner 离线签名执行；服务端 MUST NOT 持有任何 Safe owner 私钥。执行完成后索引器将市场标记为已终裁。

#### Scenario: 生成待签交易
- **WHEN** 某市场争议窗口已满且未终裁
- **THEN** 后台显示该市场的 Safe 终裁交易数据与 safeTxHash

### Requirement: 运营账户安全
热钱包私钥与徽章签名者私钥 MUST 仅存于服务端加密环境变量；任何接口、日志、错误信息 MUST NOT 输出私钥；后台写操作 MUST 要求白名单钱包签名登录（SIWE 风格，含 nonce 与过期时间）。

#### Scenario: 非白名单访问后台
- **WHEN** 非白名单地址尝试调用后台写接口
- **THEN** 返回 401/403，不执行任何链上操作
