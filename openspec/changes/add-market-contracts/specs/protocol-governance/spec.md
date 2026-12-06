## ADDED Requirements

### Requirement: 角色分离
系统 SHALL 设置独立角色：开题、判定、终裁、暂停（GUARDIAN）、超级管理员；开题与判定角色授予机器人热钱包，终裁、暂停、超级管理员 MUST 授予多签（测试网无 Safe 时为冷钱包），且热钱包 MUST 不持有后三类角色。

#### Scenario: 热钱包无法终裁
- **WHEN** 仅持有开题与判定角色的热钱包调用终裁
- **THEN** 交易 revert

### Requirement: 开市权限收紧
Controller 的开市权限 MUST 仅授予 KismetAdaptor；任何其他地址直接调用 Controller 开市 MUST revert。

#### Scenario: 绕过 Adaptor 开市被拒绝
- **WHEN** 外部地址直接调用 Controller 创建市场
- **THEN** 交易 revert

### Requirement: 暂停
GUARDIAN SHALL 能暂停与恢复协议；暂停期间买入、卖出与领奖 MUST 全部不可用，恢复后恢复正常。

#### Scenario: 暂停冻结领奖
- **WHEN** 协议被暂停后获胜者尝试领奖
- **THEN** 交易 revert；恢复后领奖成功

### Requirement: 只使用 ERC-20 USDC
所有合约 MUST 仅通过 USDC 的 ERC-20 接口（6 位小数）收付抵押品，MUST 不接受原生代币转账（无 payable 收款入口）。

#### Scenario: 向合约发送原生代币被拒绝
- **WHEN** 地址向市场或 Router 合约直接发送原生 USDC
- **THEN** 交易 revert
