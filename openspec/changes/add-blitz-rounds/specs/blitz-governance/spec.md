## ADDED Requirements

### Requirement: 不可升级的 Safe 治理
合约 SHALL 直接部署并以 `AccessControlDefaultAdminRules` 将 Safe 设为默认管理员，初始管理员移交延迟为一天。USDC、资产顺序、时间轴、价格边界及费地址 SHALL 固定。Safe SHALL 持有恢复与配置权限，Guardian SHALL 持有暂停与待结算轮作废权限。

#### Scenario: 普通用户尝试调整参数或作废
- **WHEN** 任意无相应角色的账户调用治理入口
- **THEN** 交易回滚

### Requirement: Arc 部署与清单核验
广播前脚本 SHALL 核对 `config.highPriv` 为已知 Safe v1.4.1 代理，阈值为 2，三个 owner 的集合与可信部署记录的 `config.safeOwners` 一致。Guardian 参数 SHALL 是与记录中 `config.guardian` 一致的专用 EOA，且与 Safe、部署者、热钱包和价格签名者分离。价格签名者 SHALL 与部署者、热钱包、徽章签名者、Safe、协议金库、集成方、Guardian 和脚本调用者分离。

#### Scenario: 配置缺失或 Safe 不符合记录
- **WHEN** 记录缺少专用 Guardian 或预期 owner，或链上 Safe 的实现、阈值或 owner 集合不匹配
- **THEN** 脚本拒绝广播

#### Scenario: 创建交易及产物核验
- **WHEN** 操作者为已部署的 Blitz 生成清单
- **THEN** 脚本验证 RPC 上同一 CREATE 的发送者、完整构造输入、成功回执和构造日志，并比较含不可变量的运行时代码哈希
- **AND** 确认 `currentParams` 为 100 与 60 bps、最低 1 USDC、单人 50 USDC、总池 1000 USDC、单结果 500 USDC，且清单写入专用 Guardian

### Requirement: 未来轮参数快照
费率、限额及签名者更新 SHALL 从未来轮次生效，并记录生效轮次。创世前配置可从第 0 轮生效，同轮多次更新合并。首笔下注 SHALL 固定轮次参数。费率合计 SHALL 不超过 500 bps，默认拆分为 100 与 60 bps。

#### Scenario: 空的当前轮也保留原规则
- **WHEN** Safe 更新配置后，当前轮才发生首笔下注
- **THEN** 当前轮使用原配置，下一轮使用新配置

### Requirement: 暂停与紧急退出边界
暂停 SHALL 只阻止新下注及实际价格结算。领取、签名作废、双签证明、超时退款和 Guardian 紧急作废 SHALL 保持可用。Guardian SHALL 只将待结算轮标为退款。

#### Scenario: 暂停期间退出
- **WHEN** Guardian 已暂停下注与结算
- **THEN** 用户仍可领取已结算轮的派彩，标记或领取逾期轮及签名者已隔离轮的退款

### Requirement: 费用与负债隔离
合约 SHALL 维护 `balance ≥ outstanding + feesAccrued`，并只允许向固定协议金库与集成方地址提取不可撤销的费用与余尘。费用转账失败 SHALL 原子回滚，用户领取保持独立可用。

#### Scenario: 临时计提与黑名单
- **WHEN** 一个有效轮尚未开始领取，或某费用收款地址无法接收 USDC
- **THEN** 暂计费用保留在合约，失败的提取保留账目，用户仍可领取其派彩或退款
