# Kismet 合约事件

索引器应按链 ID、交易哈希和日志序号唯一标识日志，并按区块号、交易序号、日志序号应用状态。Controller 和 Router 使用代理地址。Registry 库通过委托调用发出的日志归 Controller 代理。Market 地址从 `CreateNewMarket` 注册，之后可使用 [八份合约 ABI](abi/) 解码日志。

事件签名使用 Solidity 的规范类型。字段列中的 **★** 表示 indexed。USDC 金额以 6 位最小单位记账，OT 数量使用 18 位精度。结果的位掩码为 `1 << indexOutcomeFromZero`，同时也是其 ERC-6909 `tokenId`。多结果获胜时按位检查 `answer & tokenId != 0`。

## Controller

| 事件签名 | 发出合约 | 字段含义和索引用途 |
| --- | --- | --- |
| `CreateNewQuestionV2(bytes32,address,address,string,string,uint96,string[],string[],bytes)` | Controller | **★** `questionId` 题目 ID、**★** `oracle` 判定合约、**★** `creator` 链上创建者、`title` 标题、`imageUri` 题图、`timestampEnd` 截止时间、`outcomeNames` 结果名称、`outcomeImageUris` 结果图片、`ancillaryData` 附加数据。首版 oracle 与 creator 均为 Adaptor。用题目 ID 建档。 |
| `CreateNewMarket(address,address,uint256,bytes32,address,uint256)` | Controller | **★** `market` 市场地址、`collateral` 抵押品、`parentTokenId` 父结果 ID（首版为 0）、`questionId` 题目 ID、`curve` 曲线、`timestampStart` 开盘时间。关联题目并从同笔交易开始索引市场日志。 |
| `AddOutcome(bytes32,uint256,string)` | Controller | **★** `questionId`、`indexOutcomeFromZero` 从零起的序号、`name` 名称。按题目和序号更新结果，和初始题目快照做幂等合并。 |
| `ModifyEnd(bytes32,uint96,uint96)` | Controller | **★** `questionId`、`timestampPrev` 原截止时间、`timestampNext` 新截止时间。原值为 0 表示首次设置。记录截止时间历史。 |
| `QuestionImageUpdated(bytes32,string)` | Controller | **★** `questionId`、`imageUri` 新题图。更新题目元数据。 |
| `OutcomeImageUpdated(bytes32,uint256,string)` | Controller | **★** `questionId`、`indexOutcomeFromZero` 结果序号、`imageUri` 新结果图。更新结果元数据。 |
| `AncillaryDataUpdated(bytes32,address,bytes)` | Controller | **★** `questionId`、**★** `owner` 更新提交者、`update` 附加字节。按题目和提交者追加记录。 |
| `Resolve(bytes32,uint256,uint256)` | Controller | **★** `questionId`、`answerPrev` 原答案掩码、`answerNext` 新答案掩码。新值为 0 代表撤销。作为首次判定、改判、撤销的状态依据，和同笔交易的 Adaptor 日志关联。 |
| `Finalise(bytes32,uint256)` | Controller | **★** `questionId`、`answer` 终裁掩码。将题目标为已终裁，并开启按掩码识别的领奖。超时结算同样发出此事件。 |
| `AdaptorSet(address)` | Controller | **★** `adaptor` 注册的唯一开市和判定入口。记录首次注册地址。 |
| `RouterSet(address,address)` | Controller | **★** `previousRouter` 原 Router、**★** `newRouter` 新 Router。根据变更区块切换有效交易入口。 |
| `SetTreasury(address)` | Controller | **★** `market` 是旧 ABI 的字段名，值为新 treasury 地址。更新协议费和种子 OT 收款方。 |
| `SetProtocolFeeRate(uint80)` | Controller | `feeRateNew` 新默认协议费率，18 位定点。更新默认报价参数。 |
| `SetProtocolFeeOverride(address,uint80,bool)` | Controller | **★** `market`、`feeRate` 市场覆写费率、`isOverride` 是否启用。关闭后回退至默认费率。 |
| `CollateralWhitelist(address,bool,uint256)` | Controller | **★** `collateral` 抵押品、`isWhitelisted` 是否允许、`collateralSeedMin` 最低种子成本。更新开市配置。 |
| `CurveWhitelist(address,bool)` | Controller | **★** `curve` 曲线、`isWhitelisted` 是否允许。更新开市配置。 |
| `Paused(address)` | Controller | `account` 执行暂停的账户。设置全局交易和领奖暂停状态。 |
| `Unpaused(address)` | Controller | `account` 执行恢复的账户。清除暂停状态。 |

## Adaptor、Router 与争议登记

| 事件签名 | 发出合约 | 字段含义和索引用途 |
| --- | --- | --- |
| `Resolved(bytes32,uint256,string)` | KismetAdaptor | **★** `questionId`、`answer` 本次判定掩码、`evidenceUri` 依据链接。按题目和交易关联 `Resolve`，保存每次依据和新的争议窗口起点。 |
| `EmergencyResolved(bytes32,uint256,string)` | KismetAdaptor | **★** `questionId`、`answer` 应急改判的单一获胜掩码、`evidenceUri` 依据链接。按题目和交易关联 `Resolve`，更新争议窗口起点，普通改判次数不变。 |
| `TimeoutSettled(bytes32,uint256)` | KismetAdaptor | **★** `questionId`、`answer` 全部结果获胜的掩码。同笔交易也有 `Resolve` 和 `Finalise`。记录超时来源并沿用同一终裁状态记录。 |
| `KismetBuy(address,address,uint256,uint256,uint256,uint256,uint256)` | KismetRouter | **★** `user` 实际付款人，也是 OT 接收人、**★** `market`、**★** `tokenId`、`paid` 含两项手续费的总实付、`protocolFee` 协议费、`integratorFee` 集成费、`otOut` 到手 OT。按 `user` 归属成交并累计买入额度。 |
| `KismetSell(address,address,uint256,uint256,uint256,uint256,uint256)` | KismetRouter | **★** `user` 实际卖方、**★** `market`、**★** `tokenId`、`netProceeds` 收款方净回款、`protocolFee` 协议费、`integratorFee` 集成费、`otIn` 卖出 OT。按 `user` 归属成交并扣减累计额度。卖出可指定收款方，如需区分收款人可会同交易输入或 USDC 转账日志。 |
| `TradeLimitsSet(uint256,uint256,uint256)` | KismetRouter | `minBuy` 最低买入实付、`maxBuy` 单笔上限、`maxPerMarket` 单用户单市场累计上限。更新额度规则。 |
| `IntegratorConfigSet(address,uint256)` | KismetRouter | **★** `integrator` 集成费收款人、`integratorFeeBps` 费率（基点）。追踪费率及收款方。 |
| `DisputeAncillaryDataUpdated(bytes32,address,uint256,bytes)` | FTDisputeRegistry | **★** `questionId`、**★** `owner` 登记人、`answerProposed` 建议答案掩码、`update` 争议依据字节。按题目和登记人追加证据并记录登记时点。 |

## Market 与徽章

| 事件签名 | 发出合约 | 字段含义和索引用途 |
| --- | --- | --- |
| `MintSwapV2(address,address,uint256,uint256,uint256,uint256)` | FTMarketV2 | **★** `caller` 市场入口调用者（买入为 Router、种子单为 Controller）、**★** `receiver` OT 接收人、**★** `tokenId`、`collateralToPool` 入奖池、`otToUser` 铸发数量、`collateralToTreasury` 协议费。跟踪奖池和种子，用户成交以 Router 日志为准。 |
| `RedeemSwapV2(address,address,uint256,uint256,uint256,uint256)` | FTMarketV2 | **★** `caller` 市场入口调用者、**★** `receiver` 市场回款接收方（首版两者均为 Router）、**★** `tokenId`、`collateralFromPool` 奖池总扣款、`otToPool` 销毁数量、`collateralToTreasury` 协议费。奖池扣款含用户净回款及两项费用。 |
| `ClaimPayout(address,address,uint256,uint256,uint256)` | FTMarketV2 | **★** `caller` OT 持有人、**★** `receiver` 领奖收款方、**★** `tokenId`、`otBurned` 销毁数量、`payout` 该结果的回款。每个实际烧毁的结果都有一条记录，落败结果为 0，最后一项获胜结果分得本次事件分摊的余数。按同笔交易汇总并与 USDC 转账对账。若获胜供应为零，转往 treasury 的奖池余款直接体现在 USDC 转账中。 |
| `Transfer(address,address,address,uint256,uint256)` | FTMarketV2 | `caller` 发起转移者、**★** `sender` 转出地址、**★** `receiver` 转入地址、**★** `id` 结果 ID、`amount` 数量。用此事件维护 OT 余额及供应，零地址分别代表铸造或销毁。 |
| `Approval(address,address,uint256,uint256)` | FTMarketV2 | **★** `owner` 持有人、**★** `spender` 被授权人、**★** `id` 结果 ID、`amount` 授权量。用于授权变更，实时剩余额度可查链。 |
| `OperatorSet(address,address,bool)` | FTMarketV2 | **★** `owner` 持有人、**★** `spender` 操作方、`approved` 是否授权。跟踪 OT 全局授权。 |
| `BadgeClaimed(address,uint256,uint256)` | KismetBadge | **★** `recipient` 领取者、**★** `badgeType` 徽章类别、**★** `tokenId` NFT ID。建立地址、类别与徽章的映射。 |
| `SignerSet(address,address)` | KismetBadge | **★** `previousSigner` 原签名者、**★** `newSigner` 新签名者。跟踪 EIP-712 授权来源。 |
| `Transfer(address,address,uint256)` | KismetBadge | **★** `from` 原持有人、**★** `to` 新持有人、**★** `tokenId`。首版在铸造时记录从零地址到领取人的变更。 |
| `Locked(uint256)` | KismetBadge | `tokenId` 永久锁定的徽章 ID。记录 ERC-5192 锁定标志。 |

## 权限、代理与初始化

下表的权限合约为 Controller、KismetRouter、KismetAdaptor 和 KismetBadge。

| 事件签名 | 发出合约 | 字段含义和索引用途 |
| --- | --- | --- |
| `RoleGranted(bytes32,address,address)` | 权限合约 | **★** `role` 角色哈希、**★** `account` 获授地址、**★** `sender` 操作者。维护角色持有人，也涵盖新管理员接受移交。 |
| `RoleRevoked(bytes32,address,address)` | 权限合约 | **★** `role`、**★** `account` 被移除者、**★** `sender` 操作者。核对临时权限撤销和旧管理员移除。 |
| `DefaultAdminTransferScheduled(address,uint48)` | 权限合约 | **★** `newAdmin` 待接受地址、`acceptSchedule` 移交时刻。实际接受须晚于该时间戳。 |
| `DefaultAdminTransferCanceled()` | 权限合约 | 无字段。清空原待接受记录，随后可能有新的移交事件。 |
| `DefaultAdminDelayChangeScheduled(uint48,uint48)` | 权限合约 | `newDelay` 新延迟秒数、`effectSchedule` 生效时刻。追踪管理权延迟配置。 |
| `DefaultAdminDelayChangeCanceled()` | 权限合约 | 无字段。清空旧的待生效延迟。 |
| `Initialized(uint64)` | Controller、KismetRouter 的代理或实现 | `version` 初始化版本。代理初始化版本为 1，实现构造时由最大版本标记封锁后续初始化。 |
| `Upgraded(address)` | TransparentUpgradeableProxy | **★** `implementation` 新实现。监控首次安装及后续升级。 |
| `AdminChanged(address,address)` | TransparentUpgradeableProxy | `previousAdmin` 原代理管理员、`newAdmin` 新代理管理员。初始化时记录创建的 ProxyAdmin。 |
| `OwnershipTransferred(address,address)` | ProxyAdmin | **★** `previousOwner` 原 owner、**★** `newOwner` 新 owner。审计 Safe 对升级权的持有。 |

## ABI 中的兼容声明

这些签名用于区分兼容或标准声明。首版发布合约没有对应的发出路径。PowerCurve 与 FTLensV2 的 ABI 均无事件。

| 签名 | 声明来源或历史发出合约 | 字段含义与索引用途 |
| --- | --- | --- |
| `CreateNewQuestion(bytes32,string,address)` | 42 V1 Controller | **★** `questionId`、`title` 标题、`ptr` 题目数据指针。首版用 `CreateNewQuestionV2`。 |
| `ExtendEnd(bytes32,uint128,uint128)` | 42 V1 Controller | **★** `questionId`、`timestampPrev` 原截止、`timestampNext` 新截止。首版用 `ModifyEnd`。 |
| `SetFeeRate(address,uint256)` | 42 旧版 Controller | **★** `market`、`feeRate` 费率。首版按默认费率及覆写事件跟踪。 |
| `MintSwap(address,address,uint256,uint256,uint256,uint256)` | 42 V1 Market | **★** `caller` 调用者、**★** `receiver` 接收人、**★** `tokenId`、`collateralFromUser` 用户支出、`otToUser` 到手 OT、`collateralToTreasury` 协议费。首版用 `MintSwapV2`。 |
| `RedeemSwap(address,address,uint256,uint256,uint256,uint256)` | 42 V1 Market | **★** `caller`、**★** `receiver`、**★** `tokenId`、`collateralToUser` 用户回款、`otToPool` 销毁 OT、`collateralToTreasury` 协议费。首版用 `RedeemSwapV2`。 |
| `MintIntegratorFee(address,address,address,uint256,uint256,uint256)` | 上游 FTRouterV2 | **★** `caller` 买家、**★** `integrator` 集成方、`market`、`tokenId`、`collateralFromUser` 实付、`collateralToIntegrator` 集成费。首版用 `KismetBuy`。 |
| `RedeemIntegratorFee(address,address,address,uint256,uint256,uint256)` | 上游 FTRouterV2 | **★** `caller` 卖家、**★** `integrator` 集成方、`market`、`tokenId`、`collateralToUser` 用户回款、`collateralToIntegrator` 集成费。首版用 `KismetSell`。 |
| `ERC6909TokenUpdated(uint256,string,string)` | FTMarketV2 的 ERC-6909 基类 | **★** `id` 结果 ID、`newName` 新名称、`newSymbol` 新符号。首版题目结果名从 Controller 索引。 |
| `Approval(address,address,uint256)` | KismetBadge 的 ERC-721 接口 | **★** `owner` 持有人、**★** `approved` 被授权人、**★** `tokenId`。徽章禁用单枚授权。 |
| `ApprovalForAll(address,address,bool)` | KismetBadge 的 ERC-721 接口 | **★** `owner` 持有人、**★** `operator` 操作方、`approved` 是否授权。徽章禁用全局授权。 |
| `Unlocked(uint256)` | KismetBadge 的 ERC-5192 接口 | `tokenId` 解锁的徽章 ID。首版默认始终锁定。 |
| `EIP712DomainChanged()` | KismetBadge 的 EIP-5267 接口 | 无字段。首版按合约地址和链 ID 读取固定签名域。 |
| `RoleAdminChanged(bytes32,bytes32,bytes32)` | 权限合约的 AccessControl 接口 | **★** `role`、**★** `previousAdminRole` 原管理角色、**★** `newAdminRole` 新管理角色。首版各业务角色由 DEFAULT_ADMIN 管理。 |

## KismetBlitz

使用 Blitz 清单的合约地址，从 `startBlock` 含部署交易开始索引。结果索引 0、1、2 对应 BTC、ETH、SOL，`winnerMask` 的第 `outcome` 位对应获胜结果。金额均为 USDC 最小单位。轮次的唯一键包含链 ID、合约地址和轮号。

| 事件签名 | 字段和索引用途 |
| --- | --- |
| `BetPlaced(uint256,address,uint8,uint256)` | **★** `roundId`、**★** `user`、**★** `outcome`、`amount`。增加账户和结果的实押。轮次参数在该轮首笔成功下注时固定。 |
| `RoundSettled(uint256,uint256[3],uint256[3],uint8,uint256,uint256,bytes32,bytes32)` | **★** `roundId`、`startPrices`、`endPrices`、`winnerMask`、`total`、`fee`、`evidenceHashStart`、`evidenceHashEnd`。记录暂计费用，派彩从 `close + CLAIM_DELAY` 起开放。 |
| `RoundVoided(uint256,uint8,bytes32)` | **★** `roundId`、**★** `reason`、`evidenceHash`。理由值依次为 0 无对手盘、1 超时、2 Guardian 作废、3 签名作废、4 双签、5 签名者已隔离。标记为可全额退款。 |
| `Claimed(uint256,address,uint256,bool)` | **★** `roundId`、**★** `user`、`amount`、`isRefund`。记录实际用户到账。批量领取同笔交易按轮发事件，可与合并的 USDC 转账对账。 |
| `SignerRotated(address,address,uint256)` | **★** `previousSigner`、**★** `newSigner`、**★** `effectiveRound`。构造事件的旧签名者为零地址。后续按生效轮适用。 |
| `ParamsUpdated(uint256,uint16,uint16,uint128,uint128,uint128,uint128)` | **★** `effectiveRound`、`protocolBps`、`integratorBps`、`minBet`、`maxUserBet`、`maxRoundPool`、`maxOutcomePool`。同一生效轮按日志顺序应用最新配置。 |
| `EquivocationProved(uint64,address,bytes32,bytes32)` | **★** `t`、**★** `signer`、`digestA`、`digestB`。两个摘要已排序。同一签名者的同一摘要对只发一次。证明可关联零个、一轮或两轮退款。 |
| `SignerQuarantinedAt(address,uint64)` | **★** `signer`、**★** `t`。首次隔离时在证明事件后发出。签名者对应的其余待结算轮立即具备退款资格，实际转换时发 `RoundVoided`。 |
| `FeesReleased(uint256,uint256,uint256,bool)` | **★** `roundId`、`protocol`、`integrator`、`isDust`。首位赢家领取释放非零暂计费用，最后一位赢家领取释放非零余尘，均先于同笔 `Claimed`。 |
| `FeesWithdrawn(uint256,uint256)` | `protocolAmount`、`integratorAmount`。核对向固定费用地址的实际转账。 |
| `Paused(address)`、`Unpaused(address)` | `account` 是操作者。跟踪下注和价格结算的开放状态。 |
| `RoleGranted(bytes32,address,address)`、`RoleRevoked(bytes32,address,address)` | **★** `role`、**★** `account`、**★** `sender`。跟踪 Safe 默认管理员及 Guardian 的授权和撤销。 |
| `DefaultAdminTransferScheduled(address,uint48)`、`DefaultAdminTransferCanceled()` | **★** `newAdmin`、`acceptSchedule`。跟踪默认管理员移交的预约与取消。 |
| `DefaultAdminDelayChangeScheduled(uint48,uint48)`、`DefaultAdminDelayChangeCanceled()` | `newDelay`、`effectSchedule`。跟踪管理员移交延迟的变更与取消。 |
| `RoleAdminChanged(bytes32,bytes32,bytes32)`、`EIP712DomainChanged()` | 继承的 ABI 声明。当前 Blitz 实现没有对应的发出路径。 |

无对手盘时，轮次终态直接来自 `RoundVoided(NoCounterparty)`。已收到 `RoundSettled` 的轮次在首位赢家完成领取前仍可能收到 `RoundVoided`。索引器应按区块、交易和日志顺序回退暂计费用及 XP，并以当前最终状态区分派彩与退款。空边界的证明事件本身不会产生轮次记录。收到同笔交易内的作废、证明与隔离日志时，应先应用作废，再更新签名者状态。
