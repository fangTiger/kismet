## Why

Kismet 要在 Arc 测试网上线 42 式事件市场（结果代币 + 联合曲线定价 + 奖池结算），合约层是一切的基础：没有可交易、可结算、限额受控的合约，链下服务和前端都无从谈起。42 的开源合约（GPL-3.0）已提供定价与结算核心，但存在三处必须补齐的缺口：24 小时争议窗口未在链上强制、开市权限可被绕过、缺少交易限额与卖出零回款保护；同时需适配 Arc 的 6 位小数 USDC，且公开仓库没有测试。

## What Changes

- 新增 `contracts/` Foundry 工程，fork 42 V2 合约（`FTControllerV2`、`FTMarketV2`、`FTRouterV2`、`PowerCurve` 与数学库、`RedeemMathV2`、`FTDisputeRegistry`、`Integrator` 等），保留 GPL-3.0 声明并标注修改；不纳入 V1、`ClockCurve`、UMA/Cournot adaptor、`AncillaryData`（AGPL）。
- 新增 `KismetAdaptor`：唯一开市入口（附种子单）；判定须在市场结束后；终裁须在判定后满 24 小时；更正后窗口重计；结束 7 天未判定任何人可触发"全部结果获胜"结算。
- 新增 `KismetRouter`（基于 `FTRouterV2`）：单笔最低额、单笔上限、单地址单市场累计上限、滑点保护、卖出回款为 0 时 revert；`FTMarketV2` 改为仅接受 `KismetRouter` 调用。
- 新增 `KismetBadge`：免费、不可转让（ERC-5192）的早期测试者徽章，资格由后端 EIP-712 签名授权，无积分加成。
- 权限分离：机器人热钱包只持开题与判定角色；终裁、暂停、超级管理员归多签（测试网无 Safe 时暂用冷钱包）。
- 适配 Arc：抵押品为 Arc 测试网 USDC ERC-20（6 位）；`collateralSeedMin` 按 6 位配置；全程只走 ERC-20 路径。
- 补齐测试：单元、fuzz（6/18 位换算与取整方向）、不变量（偿付）、权限、窗口与限额专项；Arc 测试网实测瞬态存储与 USDC 转账。
- 部署脚本与部署记录（Arc 测试网），合约源码在浏览器验证。

## Capabilities

### New Capabilities
- `event-market`: 事件市场的创建、结果代币买卖（联合曲线定价、手续费）、奖池结算与领奖。
- `market-resolution`: 管理员判定、链上强制 24 小时争议窗口、更正重计、终裁、超时结算与争议登记。
- `trade-limits`: 交易入口唯一化与限额（最低额、单笔上限、单地址单市场累计上限）、滑点保护、卖出零回款保护。
- `protocol-governance`: 角色与密钥分离、开市权限收紧、暂停及其对领奖的影响、参数治理。
- `tester-badge`: 免费不可转让的早期测试者徽章领取。

### Modified Capabilities
（无，项目首个变更）

## Impact

- 新增代码：`contracts/`（Foundry 工程、源码、测试、部署脚本、`deployments/arc-testnet.json`）。
- 依赖：forge-std、solady、OpenZeppelin（含 upgradeable），版本与 42 仓库 `foundry.lock` 对齐。
- 许可：`contracts/` 目录为 GPL-3.0-or-later，修改版部署即开源并验证；前端与链下服务不拷贝 GPL 代码。
- 外部系统：Arc 测试网（chain id 5042002，RPC `https://rpc.testnet.arc.io`）、测试网 USDC。
- 后续变更依赖本变更的合约地址与事件：`add-offchain-services`（索引器、运营机器人、积分、监控）、`add-web-app`（前端、钱包、管理后台）。
