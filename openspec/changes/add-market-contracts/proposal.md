## Why

Kismet 要在 Arc 测试网上线 42 式事件市场（结果代币 + 联合曲线定价 + 奖池结算），合约层是一切的基础。42 的开源合约（GPL-3.0）提供了定价与结算核心，但经 Claude 顾问与 Codex 对照源码评审，存在必须补齐的缺口：V2 合约仍依赖 V1；Controller 不检查开市调用者；手动终裁路径可绕过截止检查与争议窗口；普通终裁不检查时间；集成费可被调用者设为 0；Market 交易可被直接调用从而绕过任何限额；6 位小数下卖出可能零回款烧币。公开仓库也没有测试。

## What Changes

- 新增 `contracts/` Foundry 工程，**只 fork 42 V2**（Controller V2、Market V2、Router V2、ERC6909、PowerCurve 与 PowerMath、RedeemMath、DisputeRegistry、Lens V2 及所需库），切除对 V1 的全部依赖，记录上游提交并保留逐文件许可头。
- 修改 `FTControllerV2`：注册 KismetAdaptor 与 KismetRouter；开市与种子仅允许 Adaptor；**删除手动终裁路径**（flag / unflag / finaliseManually）。
- 修改 `FTMarketV2`：买入与卖出仅允许 KismetRouter；赎回在烧毁 OT 前检查回款 > 0；`seed`、`claim`、OT 转账不变。
- 新增 `KismetAdaptor`：所有题目的唯一 oracle；开市（2~32 结果、同标题去重、开市后不可改截止与结果数）；判定须在截止后；不可变 24 小时争议窗口；改判重置窗口且每题最多 3 次；截止 7 天后未判定任何人可触发"全部结果获胜"超时结算。
- 新增 `KismetRouter`（基于 `FTRouterV2`，去 V1）：集成方与费率固定配置；限额按付款人与实付总额计（单笔最低/上限、单市场累计上限，买入须 receiver == 付款人）；滑点与零回款保护；事件携带用户地址。
- 新增 `KismetBadge`：ERC-721 + ERC-5192 不可转让徽章，EIP-712 签名领取。
- 部署形态：链接库 → 实现 → TransparentUpgradeableProxy 原子初始化（ProxyAdmin owner 在构造时设为高权限持有方，即 Safe 多签或测试网冷钱包）→ DEFAULT_ADMIN 两步移交高权限持有方；链上核对脚本；合约大小、存储布局、ABI 与事件清单、Gas 实测；短窗口演练使用独立部署。
- 测试：特征测试、6/18 位差分 fuzz、逐市场偿付不变量、权限、窗口、超时、限额、暂停、徽章；Arc 测试网环境实测。
- 提供 Blockscout v2 源码验证工具，用部署记录和指定的广播回执生成发布版及演练版的验证参数。

## Capabilities

### New Capabilities
- `event-market`: 事件市场创建、结果代币买卖（联合曲线、固定手续费）、奖池结算与领奖、逐市场偿付不变量。
- `market-resolution`: KismetAdaptor 唯一判定、截止后判定、不可变 24 小时争议窗口、改判与撤销、争议登记、超时结算。
- `trade-limits`: 唯一交易入口、按付款人与实付总额计的限额、滑点与零回款保护、Router 事件。
- `protocol-governance`: 角色分离、开市权限收紧、暂停语义、可升级部署与权限移交、只走 ERC-20 USDC。
- `tester-badge`: 免费、不可转让（ERC-5192）的早期测试者徽章领取。

### Modified Capabilities
（无，项目首个变更）

## Impact

- 新增代码：`contracts/`（源码、测试、部署与核对脚本、`deployments/arc-testnet.json`、ABI 导出）。
- 依赖：forge-std、solady、OpenZeppelin（含 upgradeable），版本与 42 `foundry.lock` 对齐。
- 许可：`contracts/` 为 GPL-3.0-or-later（逐文件保留原许可头，含 MIT 的 LogExpMath），修改版部署即开源并验证；前端与链下服务不拷贝 GPL 代码。
- 外部系统：Arc 测试网（chain id 5042002，RPC `https://rpc.testnet.arc.io`）、测试网 USDC。
- 后续变更依赖本变更的合约地址、ABI 与事件：`add-offchain-services`、`add-web-app`。
