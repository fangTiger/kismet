## Context

Kismet 第一版在 Arc 测试网上线 42 式事件市场。42 的合约（github.com/fortytwo-protocol/ft-contracts-public，GPL-3.0-or-later，三家审计）已实现结果代币（ERC-6909）、PowerCurve 联合曲线、奖池按比例结算与 Router。经 Claude 顾问与 Codex 对照源码评审（R1），确认以下现状（路径相对 42 仓库 `src/`）：

- **V2 依赖 V1**：`FTRouterV2` 构造函数要求 V1 Controller 且交易/批量领奖先查 V1（FTRouterV2.sol:16,56-60,213-216）；`FTDisputeRegistry` 同样（:24-28,108-111）。
- **Controller 无开市权限**：`deployMarket` 不检查调用者，creator=msg.sender，oracle 由调用方传入（FTControllerV2.sol:82-120,352-358）。
- **手动终裁旁路**：OPERATOR 先 flag、1 天后 `finaliseManually` 可用任意答案终裁，截止前或未判定亦可；flag 后普通 resolve/finalise 冻结（QuestionV2.sol:159,224,233-251；FTControllerV2.sol:182-192）。
- **普通终裁不检查时间**，resolve 可在截止前；判定与终裁仅题目 oracle 可调（FTControllerV2.sol:170-192）。
- **集成费由调用者传参**，可设为 0（FTRouterV2.sol:96-113,262-266）；协议费加在曲线成本之上（PowerMath.sol:42-43），集成费按"曲线成本 + 协议费"计（FTRouterV2.sol:400-401）。
- **Market 交易任何人可直接调用**；Market 从 msg.sender 收款、把 OT 铸给 receiver（FTMarketV2.sol:268-270）；OT 除不能转入市场外可自由转账（:560-569）。
- **种子单**走工厂专用 `seed`（onlyFactory，FTMarketV2.sol:95-100；MarketFactory.sol:100-104），不经交易入口；种子 OT 归 treasury（FTMarketV2.sol:130）。
- **零回款**：PowerCurve 在 6 位小数下也可能回款为 0（PowerMath.sol:183-190；PowerCurve.sol:111）。PowerCurve 使用 `RedeemMath`（非 V2，PowerMath.sol:7,187）。
- **暂停**：判定与终裁不受暂停影响（FTControllerV2.sol:170-180）；领奖被暂停（FTMarketV2.sol:218）；恢复需 `UNPAUSER_ROLE`（:217-223）。
- **争议登记**：仅"已判定未终裁"可登记（FTDisputeRegistry.sol:35-36），链上只能按（questionId, owner）查询（:22,60-70）。
- **部署形态**：Controller 与 Router 为可升级实现（FTControllerV2.sol:69-80；FTRouterV2.sol:56-67）；`Registry` 为需链接的外部库（Registry.sol:21）；市场工厂是 Controller 的 mixin，Controller 初始化码内嵌 Market（MarketFactory.sol:24-36）。
- 同标题复用同一 question（FTControllerV2.sol:357-364）；`claim` 遍历全部结果（FTMarketV2.sol:319-326）；截止时刻本身已停止交易（FTMarketV2.sol:553）。

Arc 特性：USDC 同时是 18 位原生 gas 与 6 位 ERC-20 接口，共享余额；确定性终局；同一时间戳可有多个区块；`maxFeePerGas ≥ 20 Gwei`；黑名单地址收付会 revert。

## Goals / Non-Goals

**Goals:**
- Arc 测试网上可用的事件市场合约：开市（含种子）、买入、卖出、判定、链上强制 24h 窗口、改判、终裁、超时结算、领奖。
- 交易唯一入口、链上限额、固定手续费、零回款保护。
- 开市权限与判定权限集中在 KismetAdaptor；关闭手动终裁旁路；角色与升级权限分离。
- 去除 V1 依赖；6 位小数 USDC 适配并以 fuzz/不变量测试证明偿付安全。
- 早期测试者徽章合约。

**Non-Goals:**
- 快速轮次（ClockCurve、Blitz adaptor）、嵌套抵押（以父 OT 为抵押品）、`addOutcome`。
- 用户自建市场、付费 NFT、代币与空投、主网部署与审计（主网前必须审计）。

## Decisions

### D1：只 fork V2，并切除 V1 依赖
- 复制范围：`FTControllerV2` 及 controllerv2/*、`FTMarketV2`、`FTRouterV2`、`FTERC6909`、`PowerCurve`、`CurveBase`、`curves/math/PowerMath.sol`（**不含** PowerMathV2）、`RedeemMath`（**不含** RedeemMathV2）、`FTDisputeRegistry`、`FTLensV2`（前端报价用，不依赖 V1）、`router/Multicallbackable.sol`（`FTRouterV2` 从中导入 `Call`/`Result` 结构体，原样保留并保持其 GPL-2.0-or-later 许可头）、`libraries/*` 中被引用者、相关 interfaces。
- 删除 `FTRouterV2`、`FTDisputeRegistry` 的 V1 构造参数、导入与分支，**不用占位地址**；不复制 V1、`ClockCurve`、UMA/Cournot adaptor、`AncillaryData`（AGPL）、`ActionFromInitiator`（仅 V1 回调使用）。
- 验收：去 V1 后交易、批量领奖、争议登记与查询均有测试覆盖。
- 记录上游提交哈希；保留逐文件许可头（含 MIT 的 `LogExpMath`）；修改文件标注"Modified by Kismet"。
- 备选：保留 V1 并部署占位 V1（被否：增加攻击面与混淆）。

### D2：Controller 增加 Adaptor 与 Router 注册
- 在 ERC-7201 存储结构体末尾追加 `adaptor`、`router` 字段（核对存储布局）；`adaptor` 只能设置一次（设置后不可更改，与 D3"Adaptor 不可更换"一致），`router` 可由 DEFAULT_ADMIN 更换；`deployMarket` / `seedLiquidity` 仅允许 `adaptor` 调用；Market 交易函数仅允许 `router` 调用。
- 仅删除手动终裁路径的入口函数（`flag` / `unflag` / `finaliseManually`）；`QuestionV2` 库内与 flag 相关的状态字段和检查保留不动——入口删除后 flag 永远无法被设置，这些检查不可达，保留可最小化对已审计库的改动。**保留 `OPERATOR_ROLE`**，它仍负责 `setWhitelistedCurve`（开市前必须把 PowerCurve 加入白名单）与 `setFeeRateOverride`，由高权限持有方持有。理由：手动路径能绕过截止检查与 24h 窗口；应急手段见 Risks（改判、暂停、升级 Controller）。
- 备选：保留手动路径并把 OPERATOR 交给高权限持有方（被否：仍是窗口旁路，且 flag 会冻结超时结算）。

### D3：KismetAdaptor 是所有题目的唯一 oracle，只存 `resolvedAt`、改判次数与已用标题集合
- 开市：仅 CREATOR；oracle 固定为 Adaptor 自身；结果数 2~32；Adaptor 以 `keccak256(标题)` 维护已用标题集合，与含附加数据的 `questionId` 无关，重复则 revert；开市后不可修改截止与增加结果：Controller 的 `modifyTimestampEnd` / `addOutcomes` 为 onlyCreator，创建者即 Adaptor，Adaptor 不暴露调用入口（保留 Controller 原函数以减少改动）。
- 判定 `resolve(questionId, answer, evidenceUri)`：仅 RESOLVER；`block.timestamp ≥ timestampEnd`；每次判定都重置 `resolvedAt`；**首次判定之后的每一次判定（直接改判，或撤销后再判定）都计入改判次数**，每题上限 3 次，超过 revert；超时结算不受该上限约束。
- 撤销 `unresolve`：仅 RESOLVER，终裁前；改判次数已用尽时 revert。
- 应急改判 `emergencyResolve(questionId, answer, evidenceUri)`：仅 FINALISER（高权限持有方）；截止后、终裁前；不计入改判次数；重置 `resolvedAt`。用于判定热钱包失陷或改判次数用尽后的纠错，无需升级 Controller。
- 终裁 `finalise`：仅 FINALISER；`block.timestamp ≥ resolvedAt + DISPUTE_WINDOW`；`DISPUTE_WINDOW` 为 immutable（发布部署 = 24h）。
- 超时结算 `settleTimeout`：任何人；`block.timestamp ≥ max(timestampEnd + 7 days, lastUnresolvedAt + DISPUTE_WINDOW)` 且题目当前处于未判定状态（包括撤销判定之后）。`lastUnresolvedAt` 防止判定热钱包在截止 7 天后「撤销 → 立即超时结算」绕过争议窗口；撤销后的窗口期内，高权限持有方可经 Adaptor 的 DEFAULT_ADMIN 撤换判定密钥并重新判定；同一交易内以"当前全部结果"位掩码判定并终裁，不经 24h 窗口。与 RESOLVER 同块竞争时以先上链者为准。
- KismetAdaptor 在本变更中不可更换；若未来更换，必须迁移 `titleUsed` 与 `correctionCount`（Controller 对同标题复用同一 question，新 Adaptor 无法独立开同名题）。
- Adaptor 持久化：`resolvedAt[questionId]`、`correctionCount[questionId]`、`lastUnresolvedAt[questionId]`、`titleUsed[keccak256(标题)]`；截止时间、答案、状态一律从 Controller 读取，不重复存储。

### D4：KismetRouter 固定手续费与限额口径
- 集成方地址与费率（100 bps）为合约参数（治理可调），**不接受调用者传参**；协议费默认 1% 由 Controller `feeRateDefault` 配置，仅 OPERATOR（高权限持有方）可按市场覆盖。
- 买入手续费（以曲线成本 C 为基数）：协议费 = r_p × C（r_p 默认 1%）；集成费 = r_i × (C + 协议费)（r_i = 100 bps）；取整按 42 公式（协议费见 PowerMath，集成费见 Integrator 库）。卖出口径见下条。
- 限额以 **msg.sender（付款人）** 计；买入要求 `receiver == msg.sender`；金额按含两项手续费的实付总额；卖出按净回款扣减累计额，下限为 0。说明：多地址加 OT 转账可绕过，属软上限，配合链下风控。
- 两种卖出入口都检查净回款 > 0 与 `minCollateralOut`；Router 事件带用户地址（Market 事件中的 caller 是 Router）。
- 卖出手续费口径：Market 释放的抵押 = 曲线回款扣赎回税；协议费从中扣除留在 treasury；集成费以「扣除协议费后的回款」为基数由 Router 扣除；**奖池减少额 = 用户净回款 + 集成费 + 协议费**。
- 累计额度保存在 Router 代理存储中，升级 Router 实现不影响额度；若更换为新的 Router 代理地址，额度从零开始（测试网可接受，写入 Risks）；同块多笔与批量调用均逐笔累计。
- Router 不支持嵌套抵押。

### D5：Market 层改动最小化
- 交易函数加 `onlyRouter`；赎回在烧毁 OT 之前检查回款 > 0；`seed`（onlyFactory）、`claim`（任何人）、OT 转账保持不变。
- 理由：限额必须链上不可绕过；种子路径与领奖不受影响（已核实）。

### D6：6 位小数适配
- 沿用 42 换算：曲线内部 18 位，出入口按 `10**collateralDecimals`，买入应付上取整、卖出回款下取整；协议费按 PowerMath 公式取整；集成费一般向下取整，唯一例外是「指定回款金额卖出」路径由净额反推总额时向上取整（Integrator 库）；领奖按剩余奖池与剩余获胜供应滚动计算。
- Arc 测试网曲线参数采用用户确认的 42 上游 `deployments/56-core.json` 中 `PowerCurve[0]`，种子门槛为 `1000000`（1 USDC）。
- 偿付不变量按**每个市场**：`USDC 余额 ≥ totalMarketCap`；终裁后最后一个领奖者拿走余数，全部领取后 `totalMarketCap == 0`（无外部转入时余额同样归零）。
- 种子单同样计收协议费；tick 与取整按 42 公式，测试以公式期望值断言。

### D7：部署形态与权限
- **高权限持有方**：Safe 多签；若 Arc 测试网没有 Safe 部署，则为离线保存私钥的冷钱包（主网前必须切换为多签）。下文所有高权限角色均归高权限持有方。
- 代理类型：Controller 与 Router 未继承 UUPS，使用 OpenZeppelin v5 **TransparentUpgradeableProxy**（构造时创建 ProxyAdmin，`initialOwner` = 高权限持有方），在构造参数中携带初始化调用，原子完成初始化。
- 顺序：链接库（Registry 等）→ 实现合约 → Transparent 代理（含初始化）→ 注册 adaptor/router → 部署者临时授予自身 OPERATOR 并将 PowerCurve 加入白名单 → 配置参数 → 角色授予（OPERATOR 等给高权限持有方）→ DEFAULT_ADMIN 两步转移给高权限持有方并 accept → 撤销部署者全部角色（含临时 OPERATOR）。
- 角色：CREATOR、RESOLVER → 机器人热钱包；FINALISER、GUARDIAN（暂停）、UNPAUSER、OPERATOR（曲线白名单、费率覆盖）、DEFAULT_ADMIN、ProxyAdmin owner → 高权限持有方。treasury 与集成方地址由高权限持有方持有。
- 参数调整权：Router 限额、集成方地址与费率、Badge 签名者、Controller 的 router 注册均仅 DEFAULT_ADMIN 可调；adaptor 注册为一次性设置。
- 部署后运行链上核对脚本：断言各角色持有者（含 OPERATOR）、ProxyAdmin owner、部署者无残留权限、关键参数。
- 交付：事件清单、ABI 导出、合约大小检查（**运行码 ≤ 24 KiB**，含 SSTORE2 存放 Market 创建码的数据合约 = 创建码 + 1 字节前缀；**初始化码 ≤ 48 KiB**，EIP-3860）、存储布局快照、32 结果开市与"全部获胜"领奖 Gas 实测。
- 编译：Controller 及其救援实现与 Lens 使用 200 次优化配置。部署脚本将默认优化配置生成的 Market 创建码作为 Controller 实现构造参数传入，工厂将其写入 SSTORE2。救援实现可从现有数据合约读取同一份创建码。
- 演练：发布部署 `DISPUTE_WINDOW = 24h`；短窗口演练使用一整套独立部署。两套合约各自管理角色，可共用同一个 Safe。
- 源码验证：用部署记录和明确指定的成功回执匹配 CREATE 交易。通过相同的编译配置与 Registry 地址还原创建码，剥离该前缀取得构造参数。两个 ProxyAdmin 由代理构造创建，构造参数使用各自的 Safe owner。Blockscout v2 逐个接收标准 JSON 输入，随后按地址查询状态。SSTORE2 数据由链上核对比对创建码哈希。

### D8：暂停语义
- GUARDIAN 暂停后：买入、卖出、领奖不可用；判定、改判、终裁、超时结算与时间计算不受影响；UNPAUSER 恢复。写入用户条款。

### D9：争议登记
- 沿用 `FTDisputeRegistry`（去 V1）：仅在"已判定、未终裁"期间可登记（窗口满 24 小时但尚未终裁时仍可登记，登记不阻止终裁）；链上按（questionId, 登记人）查询；按市场汇总由下一变更的索引器提供。

### D10：KismetBadge
- ERC-721 + ERC-5192：`locked` 恒为 true，发出 `Locked` 事件，`supportsInterface` 声明 ERC-5192；转账与授权转账一律 revert；查询不存在的 tokenId revert。
- EIP-712 领取（地址、类型、过期时间；域含 chainId 与合约地址）；每地址每类型限领一枚；签名者可治理更换。"无积分加成"属于链下积分规则，不在合约约束。

### D11：只走 ERC-20 USDC
- 实现合约不提供 `receive` 与 payable `fallback`；Transparent 代理自带的转发 `fallback` 保留（转发到实现后因无收款入口而 revert）。验收：向市场、Controller 代理、Router 代理、Adaptor、Badge、DisputeRegistry 发送原生代币均 revert（SSTORE2 数据合约除外）。Arc 原生余额与 ERC-20 共享，混用会导致精度混乱。

## Risks / Trade-offs

- [42 代码无公开测试] → 先写特征测试锁定原行为，再改代码。
- [瞬态存储兼容性] → 主持人已验证 Arc 支持瞬态存储，测试交易见合约 README。
- [限额为软上限] → 链下风控与积分防刷配合；主网前评估是否引入身份层。
- ["全部获胜"超时结算每份 OT 应得份额相同（取整余数归最后领取者），高价结果买家相对吃亏；已收手续费与赎回税不退] → 写入用户条款与界面提示。
- [treasury 或集成方地址被 USDC 拉黑会使需要向其转账的交易（默认费率下的买入与卖出）revert] → 链下监控（下一变更），治理可更换地址。
- [改判可推迟终裁] → 每题改判上限 3 次 + 链下告警。
- [Router 升级权限可动用用户对 Router 的 USDC 授权] → 升级权限归高权限持有方；前端默认按需额度授权。
- [删除手动终裁后缺少应急手段；KismetAdaptor 不可升级且是所有题目的固定 oracle，若其缺陷导致题目卡死] → 终裁前可改判（≤3 次）与暂停；**最终恢复手段是由高权限持有方升级 Controller 实现**修复卡死题目，任务中包含该演练测试；终裁后不可更改，依赖 24h 窗口与争议登记。
- [更换 Router 代理地址会清零按地址累计的额度] → 优先通过升级实现变更 Router；测试网可接受。
- [treasury、集成方或用户被 USDC 拉黑] → 相关交易整体原子回滚，测试覆盖；链下监控。
- [未审计] → 仅测试网；主网前审计。

## Migration Plan

全新部署，无数据迁移：
1. Arc 测试网环境实测（瞬态存储、USDC 转账、Gas 参数）。
2. 按 D7 顺序部署发布版本，运行链上核对脚本，浏览器验证源码，写入 `contracts/deployments/arc-testnet.json`。
3. 独立部署一套短窗口演练版本，完成"开市 → 买 → 卖 → 判定 → 终裁 → 领奖"与"超时结算"演练，记录交易哈希。
回滚：测试网重新部署并更新部署记录。

## Open Questions

- （已解决）Arc 测试网已部署 Safe v1.4.1（SafeProxyFactory 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67），发布部署使用 Safe。
- （已解决）测试网曲线采用 42 上游 `PowerCurve[0]`，种子门槛为 1 USDC。
- 价格区间市场的判定依据：第一版由管理员按公开行情判定并附截图，链上不接预言机。
