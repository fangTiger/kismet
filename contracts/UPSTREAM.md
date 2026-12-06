# 42 上游源码

- 仓库 [fortytwo-protocol/ft-contracts-public](https://github.com/fortytwo-protocol/ft-contracts-public)
- 提交 `fc7b6772c274f68d595f5afe1e90950c7f7d2af6`

下列路径均相对于上游 `src/`。复制保留相对路径，目标根目录为本项目的 `contracts/src/ft/`。工程依赖锁定在与上游相同的版本，见 `foundry.lock`。

## 复制清单

- `FTERC6909.sol`
- `FTMarketV2.sol`（买卖仅接受 Controller 注册的 Router，零回款赎回在烧毁 OT 前回滚）
- `FTRouterV2.sol`（改为仅通过 V2 Controller 验证市场，保留 V2 交易、批量调用和批量领奖）
- `adaptors/FTDisputeRegistry.sol`（改为仅通过 V2 Controller 验证题目，沿用登记规则和查询结果）
- `controllerv2/ControllerStorage.sol`（在 ERC-7201 治理结构体末尾追加 `adaptor`、`router`）
- `controllerv2/FTControllerV2.sol`（改用 V2 接口读取市场配置、开始时间和题目 ID，注册 Adaptor 与 Router，仅允许 Adaptor 开市和下种子单，拒绝嵌套抵押开市，移除手动终裁入口）
- `controllerv2/Governance.sol`
- `controllerv2/MarketFactory.sol`（移除嵌套抵押市场专用部署分支，由 Controller 拒绝这类新市场）
- `controllerv2/Registry.sol`（移除手动终裁与标记题目的库入口）
- `curves/CurveBase.sol`
- `curves/PowerCurve.sol`（改用 V2 接口读取抵押品小数位数、注册表和开始时间）
- `curves/math/PowerMath.sol`
- `interfaces/IFTControllerV2.sol`（声明 Adaptor 与 Router 注册接口及事件）
- `interfaces/IFTCurve.sol`
- `interfaces/IFTMarketV2.sol`
- `interfaces/IRegistry.sol`
- `lens/FTLensV2.sol`
- `libraries/Decoder.sol`
- `libraries/Errors.sol`（添加入口权限、地址注册、嵌套抵押和零回款错误）
- `libraries/Event.sol`（更新两处旧版事件注释，并移除手动终裁路径专用事件）
- `libraries/FTMath.sol`
- `libraries/Integrator.sol`
- `libraries/LogExpMath.sol`
- `libraries/Market.sol`
- `libraries/QuestionV2.sol`
- `libraries/RedeemMath.sol`
- `libraries/StringLib.sol`
- `libraries/TokenHelper.sol`
- `router/Multicallbackable.sol`（保留原有的 GPL-2.0-or-later 许可头，提供 Router 使用的 `Call` 和 `Result`）

市场配置读取所用的签名在两版接口中一致，因此直接改用 `IFTMarketV2`。上游 `FTLensV2` 使用市场类型判断和报价兼容分支，编译只依赖 V2 接口。

## Kismet Router 派生版本

`contracts/src/kismet/KismetRouter.sol` 复制自本仓库去除 V1 依赖后的 `contracts/src/ft/FTRouterV2.sol`，沿用 GPL-3.0-or-later。派生版本保留四种交易路径、`multicall` 和 `claimAllSimple`，使用治理配置的集成费及按付款人与市场记录的额度，拒绝嵌套抵押，并提供净回款保护和包含实际手续费的成交事件。

额度保存在 Router 代理的 ERC-7201 命名空间中。升级同一代理的实现会保留额度。Controller 更换为新部署的 Router 代理时，新代理上的累计额度从零开始，旧代理中的记录仍可查询。

## 未复制清单及原因

- `FTMarket.sol`、`FTRouter.sol`、`controller/FTMarketController.sol`、`controller/mixins/Governance.sol`、`controller/mixins/MarketFactory.sol`、`controller/mixins/Registry.sol`、`interfaces/IFTMarket.sol`、`lens/FTLensBV1.sol`、`libraries/Question.sol`。这些文件属于 V1。V2 调用所需的市场读取方法已由 V2 接口提供。
- `interfaces/IFTCallback.sol`、`router/ActionFromInitiator.sol`、`router/ActionSimple.sol`。这些接口和辅助代码由 V1 交易流程使用，V2 Router 的编译闭包无需引入。
- `curves/ClockCurve.sol`、`curves/math/ClockMath.sol`。首版范围排除快速轮次曲线。
- `curves/PowerLDACurve.sol`、`curves/PowerLDACurveV2.sol`、`curves/math/LDAMath.sol`、`curves/math/PowerLDAMath.sol`、`curves/math/PowerMathV2.sol`、`libraries/RedeemMathV2.sol`、`libraries/Fedec.sol`、`interfaces/IFTCurveKink.sol`。首版采用 `PowerCurve`，其编译闭包使用 `PowerMath.sol` 与 `RedeemMath.sol`。
- `adaptors/FTAdaptor.sol`、`adaptors/FTCournotAdaptor.sol`、`adaptors/FTUmaAdaptor.sol`、`adaptors/interfaces/IOptimisticOracleV2.sol`、`adaptors/libraries/AncillaryData.sol`。Kismet 将自行实现 Adaptor，保留上游争议登记合约。
- `Wrapped6909Factory.sol`。V2 市场直接使用 ERC-6909，编译无需引入代币包装工厂。
- `lens/Reverter.sol`。V2 Lens 的编译闭包不引用此库。

上游的部署脚本、部署记录和其他工程文件也不属于本次源码复制范围。
