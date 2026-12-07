## ADDED Requirements

### Requirement: 题库
系统 SHALL 维护题库：链上标题（单一字符串，用于 `createMarket` 与 `titleUsed` 去重）、中英展示标题、2~32 个结果名称（中英）、分类、开盘时间、截止时间、判定依据要求、种子 OT 数量（所有结果统一使用同一 `otSeed`，tick 整数倍，与合约 `createMarket` 一致）、种子支出上限、状态（草稿/待开市/已开市/失败）。链上标题 MUST 在题库内唯一，并在保存时校验链上 `titleUsed(keccak256(标题))` 为 false。

#### Scenario: 标题重复
- **WHEN** 录入的链上标题与题库或链上已用标题重复
- **THEN** 系统拒绝保存并提示

### Requirement: 按计划开市
调度任务（每 15 分钟）SHALL 对开盘时间在未来"开市提前量"（默认 2 小时）内的待开市题目，由热钱包按种子支出上限精确授权 USDC 并经 KismetAdaptor `createMarket` 开市，从回执解析市场地址与 questionId 写回题库；余额不足时不发送并告警。

#### Scenario: 到点开市
- **WHEN** 待开市题目进入开市提前量窗口且热钱包余额充足
- **THEN** 链上创建市场，题库记录市场地址、questionId 与交易哈希

### Requirement: 判定提交（即时）
后台 SHALL 在运营确认后立即（不等待调度）由热钱包提交 `resolve(questionId, answer, evidenceUri)`；提交前校验已截止、答案为单一获胜结果；改判与撤销需二次确认，改判次数已用尽时禁止撤销（与合约一致）。广播后 SHALL 在最多 8 秒的配置预算内读取回执；取得成功回执与区块时间时 SHALL 立即在审计记录确认区块、判定或撤销时间、争议窗口截止时间，并随响应返回判定时间与截止时间。市场投影仍按区块顺序索引。

#### Scenario: 提交判定
- **WHEN** 运营为已截止市场选择结果 A、填写依据并确认
- **THEN** 链上判定成功，市场显示争议窗口截止时间

#### Scenario: 判定回执延迟
- **WHEN** 判定、改判或撤销在广播后的等待预算内尚未取得回执或成功回执对应的区块时间
- **THEN** SHALL 返回 `pending` 与交易哈希；调度后续取得成功回执与区块时间时 SHALL 补齐审计派生字段

### Requirement: 超时结算自动化
调度任务 SHALL 对截止已满 7 天、当前未判定且撤销后已满争议窗口的市场调用 `settleTimeout`（无权限要求，可由热钱包发送）。

#### Scenario: 超时市场被自动结算
- **WHEN** 某市场截止已满 7 天且从未判定
- **THEN** 下一次调度时提交 settleTimeout，市场进入超时结算状态

### Requirement: Safe 终裁交易准备
系统 SHALL 把争议窗口已满、当前处于已判定状态且未终裁的市场（排除已撤销判定的市场）的 `finalise(questionId)` 合并为 Safe 交易（经 MultiSendCallOnly v1.4.1），每批最多 10 个市场（配置项），打包前对每笔 `finalise` 以 Safe 地址为 from 做 eth_call 模拟，失败的市场排除并告警，Safe 交易的 operation 为 DELEGATECALL（1）、目标为 MultiSendCallOnly，按当前 Safe nonce 生成 safeTxHash 与 calldata，在后台展示并提供 `safe-exec.sh` 命令模板（`safe-exec.sh` 需扩展 operation 参数，且仅允许对 MultiSendCallOnly 使用 DELEGATECALL）；Safe nonce 变化或市场集合变化时 MUST 重新生成；服务端 MUST NOT 持有任何 Safe owner 私钥。

#### Scenario: nonce 变化后重新生成
- **WHEN** Safe 执行了其他交易使 nonce 改变
- **THEN** 后台标记旧终裁交易失效并生成新的 safeTxHash

### Requirement: 交易发送器（运营账户）
运营交易 SHALL 遵循"签名 → 落库 → 广播"：在本地签名后把原始交易与哈希写入 `pending_tx`（含业务键、发送地址、nonce），再广播；同一发送地址的发送 MUST 通过数据库锁串行；瞬时错误时只重发**同一份原始交易**；上一笔同 nonce 交易未确认前 MUST NOT 为同一业务键签发新交易；超时未确认时按同 nonce 提高费用替换并记录替换链；`pending_tx` MUST 对（发送地址, nonce）建立唯一约束，同一 nonce 的原交易与替换交易中**以实际上链者为准**，其余标记为已替换。

读取及广播在主 RPC 瞬时故障时 SHALL 切换备用 RPC（如已配置）。当链上已确认 nonce 超过待处理记录的 nonce 且所有替换链哈希均无回执，系统 SHALL 持久化首次观测时间并停止使用该 nonce 广播或签名。经可配置确认期且所有配置节点均确认完整替换链无回执后，系统 SHALL 写严重告警，提示人工核查，并将记录标记为终态 `superseded_external`，保留原始交易和替换链并继续后续运营发送。

#### Scenario: 广播后断线
- **WHEN** 广播后连接中断、未拿到回执
- **THEN** 下次运行按哈希查询回执，未上链则重发同一原始交易，不产生第二笔交易

#### Scenario: 并发发送
- **WHEN** 调度任务与后台判定同时需要热钱包发送交易
- **THEN** 两笔交易按锁串行，nonce 不冲突

#### Scenario: 库外交易消耗运营 nonce
- **WHEN** 链上已确认 nonce 超过本地待确认记录的 nonce，且确认期前后均查不到该记录或其任何替换交易的回执
- **THEN** 系统 SHALL 持久化 `superseded_external` 并记录严重告警，后续业务 SHALL 使用新的链上 nonce，不再为被消耗的 nonce 签名

#### Scenario: RPC 瞬时故障切换
- **WHEN** 主 RPC 读取或广播遇到瞬时故障且配置了备用 RPC
- **THEN** 发送器 SHALL 转向备用 RPC，重发时沿用已落库的原始交易字节

### Requirement: 后台鉴权与审计
后台写接口 MUST 要求白名单 EOA 地址按 ERC-4361（SIWE）登录：校验域名、URI、chainId、签发与过期时间，nonce 服务端保存且一次性使用；会话 Cookie 为 HttpOnly、Secure、SameSite=Strict，可撤销；所有写操作 MUST 写审计表（操作人、操作、参数、交易哈希、时间）。热钱包与徽章签名者私钥 MUST 仅存于服务端加密环境变量，任何接口、日志与错误 MUST NOT 输出私钥。

后台 SIWE 的 nonce 与登录接口 SHALL 在解析请求体前分别按来源 IP 进行数据库限流。

#### Scenario: 非白名单访问后台
- **WHEN** 非白名单地址调用后台写接口
- **THEN** 返回 401/403，不执行任何链上操作

#### Scenario: SIWE 接口的来源 IP 超出配额
- **WHEN** 同一来源 IP 在一个计数窗口内用尽某个 SIWE 接口的配额
- **THEN** 系统 SHALL 返回 429，且不签发 nonce 或继续登录验证

#### Scenario: 审计记录
- **WHEN** 运营提交一次判定
- **THEN** 审计表记录操作人、市场、答案、依据链接、交易哈希与时间

### Requirement: 运营发送记录备份
加密备份 SHALL 保留 `pending_tx` 与 `transaction_attempt` 的完整记录，包括原始签名交易、哈希、nonce、费用、发送状态、外部占用观测和替换关系。恢复 SHALL 在同一事务中检查这些目标表为空后导入。

#### Scenario: 恢复带替换链的待确认交易
- **WHEN** 把包含待确认交易及其替换记录的备份导入已迁移的空目标库
- **THEN** 恢复 SHALL 保留业务键、nonce 和每笔尝试的原始交易、哈希与替换关系，以便发送器继续按原记录核对回执
