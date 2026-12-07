## ADDED Requirements

### Requirement: 角色分离
系统 SHALL 设置独立角色（下文「高权限持有方」指 Safe 多签；Arc 测试网已部署 Safe v1.4.1，因此发布部署 MUST 使用 Safe）：开题（CREATOR）、判定（RESOLVER）、终裁（FINALISER）、暂停（GUARDIAN）、恢复（UNPAUSER）、运营配置（OPERATOR：曲线白名单与费率覆盖）、超级管理员（DEFAULT_ADMIN）与 ProxyAdmin owner。CREATOR、RESOLVER 授予机器人热钱包；其余 MUST 授予高权限持有方，热钱包 MUST 不持有其余角色。Router 限额、集成方地址与费率、Badge 签名者、Controller 的 router 注册 MUST 仅 DEFAULT_ADMIN 可调；Controller 的 adaptor 注册 MUST 只能设置一次，设置后任何角色都不可更改。

#### Scenario: 热钱包无法终裁
- **WHEN** 仅持有 CREATOR、RESOLVER 的热钱包调用终裁
- **THEN** 交易 revert

#### Scenario: adaptor 注册不可更改
- **WHEN** DEFAULT_ADMIN 在 adaptor 已注册后尝试再次设置 adaptor 地址
- **THEN** 交易 revert

#### Scenario: 热钱包无法调整限额
- **WHEN** 热钱包调用 Router 修改单笔上限
- **THEN** 交易 revert

### Requirement: 开市权限收紧
Controller 的开市与种子函数 MUST 仅允许已注册的 KismetAdaptor 调用。

#### Scenario: 绕过 Adaptor 开市被拒绝
- **WHEN** 外部地址直接调用 Controller 创建市场
- **THEN** 交易 revert

### Requirement: 暂停语义
GUARDIAN SHALL 能暂停协议，UNPAUSER SHALL 能恢复。暂停期间买入、卖出与领奖 MUST 不可用；判定、改判、终裁、超时结算 MUST 不受暂停影响，时间照常计算。

#### Scenario: 暂停冻结交易与领奖
- **WHEN** 协议暂停后用户买入或领奖
- **THEN** 交易 revert；UNPAUSER 恢复后成功

#### Scenario: 暂停期间仍可终裁
- **WHEN** 协议暂停期间，判定已满 24 小时，终裁角色调用终裁
- **THEN** 终裁成功

### Requirement: 可升级部署与权限移交
Controller 与 Router SHALL 以 TransparentUpgradeableProxy 部署并在同一交易内初始化；ProxyAdmin owner 与 DEFAULT_ADMIN MUST 归高权限持有方（DEFAULT_ADMIN 两步转移并接受），部署者 MUST 不保留任何角色。系统 SHALL 提供链上核对脚本断言上述状态。

链上核对脚本 MUST 从 Controller 指定的 SSTORE2 数据合约读取 Market 创建码，分别将其哈希与本地默认优化配置生成的 FTMarketV2 创建码哈希及部署记录中的哈希比对。

严格核对 MUST 从部署记录的首个区块开始，按可配置的固定区块跨度查询 Controller、Router、Adaptor、Badge 的 `RoleGranted` 日志，并检查每项仍有效的授权是否符合对应合约的角色名单。

#### Scenario: 部署后核对
- **WHEN** 在高权限持有方接受 DEFAULT_ADMIN 移交后运行链上核对脚本（严格模式）
- **THEN** 各角色持有者（含 OPERATOR）与预期一致，ProxyAdmin owner 为高权限持有方，部署者无任何角色，发布部署的 DISPUTE_WINDOW 等于 24 小时，Controller、Router、Adaptor 实现的运行码与本地编译产物一致，链上 Market 创建码与本地编译产物一致

#### Scenario: 移交未完成时严格核对失败
- **WHEN** DEFAULT_ADMIN 移交尚未被接受时运行严格模式核对
- **THEN** 核对失败并指出待接受的移交

#### Scenario: 存在名单外角色时严格核对失败
- **WHEN** 任一合约存在通过 RoleGranted 授予、当前仍持有、且不在预期名单中的角色持有者
- **THEN** 严格模式核对失败并列出该地址与角色

#### Scenario: 链上 Market 创建码与本地产物不一致
- **WHEN** 部署记录中的哈希与链上 Market 创建码一致，但链上创建码与本地默认优化配置的 FTMarketV2 创建码不同
- **THEN** 核对失败，错误明确指出 Market 创建码与本地产物不一致

#### Scenario: 升级 Controller 修复卡死题目
- **WHEN** 因 Adaptor 缺陷导致某题无法判定，高权限持有方经 ProxyAdmin 升级 Controller 实现并执行修复
- **THEN** 该题可被结算，其余市场的状态与资金不受影响

#### Scenario: 实现合约不可被初始化
- **WHEN** 任意地址直接调用实现合约的初始化函数
- **THEN** 交易 revert

### Requirement: Arc 部署源码验证

源码验证工具 SHALL 从部署记录和操作者明确指定的成功广播回执构造 Blockscout v2 标准 JSON 验证请求，覆盖发布版及可选演练版的核心合约、两个透明代理和两个 ProxyAdmin。

#### Scenario: 生成指定部署的验证参数

- **WHEN** 操作者指定匹配的部署记录和回执
- **THEN** 工具按部署时的编译配置和库地址匹配创建码并取得构造参数，为两个 ProxyAdmin 使用部署记录中的 Safe owner。

#### Scenario: 预览或提交验证

- **WHEN** 操作者选择空跑或正式提交
- **THEN** 空跑只打印准备提交的参数。正式提交按可配置间隔为每个地址发送一次 POST 请求，并查询和打印验证状态。

### Requirement: 只使用 ERC-20 USDC
所有合约 MUST 仅通过 USDC 的 ERC-20 接口（6 位小数）收付抵押品；实现合约 MUST 不提供 `receive` 与 payable `fallback`（Transparent 代理的转发 fallback 除外）；该约束适用于市场、Controller、Router、Adaptor、Badge、DisputeRegistry，不适用于 SSTORE2 存放 Market 创建码的数据合约。

#### Scenario: 收款方被拉黑时原子回滚
- **WHEN** 在默认费率（两项手续费均大于 0）下，treasury 或集成方地址被 USDC 拉黑后用户买入
- **THEN** 交易整体 revert，用户余额、市场状态与累计额度均不变

#### Scenario: 集成方被拉黑不影响直接领奖
- **WHEN** 集成方地址被拉黑后，获胜者直接调用市场合约领奖
- **THEN** 领奖成功

#### Scenario: 向合约发送原生代币被拒绝
- **WHEN** 地址向市场、Router 代理、Controller 代理或 Adaptor 直接发送原生 USDC
- **THEN** 交易 revert
