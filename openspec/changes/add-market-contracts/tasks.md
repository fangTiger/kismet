## 1. 工程与环境

- [x] 1.1 创建 `contracts/` Foundry 工程，依赖版本与 42 `foundry.lock` 对齐（forge-std、solady、OpenZeppelin 及 upgradeable），配置 remappings 与 `foundry.toml`；`contracts/UPSTREAM.md` 记录 42 上游仓库与提交哈希
- [x] 1.2 按 design D1 清单复制 42 V2 源码到 `contracts/src/ft/`（只含 PowerMath.sol 与 RedeemMath，不含 V2 版本；保留 Multicallbackable.sol 及其 GPL-2.0-or-later 头），保留逐文件许可头，修改文件标注"Modified by Kismet"；确认不含 V1、ClockCurve、UMA/Cournot adaptor、AncillaryData、ActionFromInitiator
- [x] 1.3 切除 V1 依赖：删除 `FTRouterV2`、`FTDisputeRegistry` 的 V1 构造参数、导入与分支（不使用占位地址），`forge build` 通过；补测试覆盖去 V1 后的交易、批量领奖、争议登记与查询
- [x] 1.4 添加 `contracts/LICENSE`（GPL-3.0-or-later）与 `contracts/README.md`（来源、修改说明、构建与测试命令）
- [x] 1.5 Arc 测试网环境实测：瞬态存储和 USDC ERC-20 转账成功，发布部署回执的实际 Gas 单价为 30 gwei。README 已记录交易哈希、Foundry 限制及 Cast 复测命令。

## 2. 42 原有行为的特征测试（改代码前）

- [x] 2.1 测试夹具：以代理部署 Controller V2（链接 Registry 库）、PowerCurve、Router V2（去 V1 后）、6 位小数 Mock USDC，提供开市、买、卖、判定、终裁、领奖辅助函数
- [x] 2.2 特征测试：买入边际价格随供应上升、卖出回款与赎回税、手续费基数（买入：协议费基于曲线成本，集成费基于成本 + 协议费；卖出：协议费基于扣税回款，集成费基于扣协议费后回款）、奖池减少 = 用户净回款 + 集成费 + 协议费、种子单计收协议费；买入与卖出的非 tick 整数倍数量均 revert；协议费率默认值与 OPERATOR 覆盖；按 42 公式与 Integrator 库期望值断言取整
- [x] 2.3 特征测试：获胜供应为 0 时领奖转入 treasury；滚动兑付（领取额 = 剩余奖池 × 获胜 OT ÷ 剩余获胜供应，向下取整，如 10 单位分给 4 名等额持有者为 2/2/3/3）、非获胜 OT 领取为 0、重复领取 revert、最后领取者拿走余数
- [x] 2.4 Fuzz 差分：同一买入/卖出序列（不含领奖）在 6 位与 18 位抵押品下价值差仅为取整级别且方向有利于奖池；领奖取整单独以滚动兑付公式断言

## 3. Controller 与 Market 修改

- [x] 3.1 Controller：ERC-7201 结构体末尾追加 `adaptor`（一次性设置）、`router`（DEFAULT_ADMIN 可更换）字段与设置函数，补"重复设置 adaptor revert"测试；`deployMarket` / `seedLiquidity` 仅允许 adaptor；生成存储布局快照并与原版比对
- [x] 3.2 Controller：确认 `modifyTimestampEnd` / `addOutcomes` 为 onlyCreator 且创建者恒为 Adaptor（Adaptor 无对应入口），补测试；仅删除手动终裁入口函数（flag / unflag / finaliseManually），QuestionV2 内 flag 检查保留（不可达），保留 OPERATOR_ROLE 的 `setWhitelistedCurve` 与 `setFeeRateOverride`；确认 ABI 中无手动终裁函数
- [x] 3.3 Market：买入与卖出函数仅允许已注册 router；赎回在烧毁 OT 前检查回款 > 0；`seed`、`claim`、OT 转账不变；首版拒绝嵌套抵押
- [x] 3.4 测试：绕过 Adaptor 开市被拒、绕过 Router 交易被拒、直接领奖成功、手动终裁函数不存在、零回款赎回 revert 且 OT 不变

## 4. KismetAdaptor（market-resolution）

- [x] 4.1 开市：仅 CREATOR；oracle 固定为自身；结果数 2~32；以 `keccak256(标题)` 去重（独立于 questionId）；经工厂 seed 下种子（≥ `collateralSeedMin`），种子 OT 归 treasury；不提供修改截止与增加结果的入口
- [x] 4.2 判定：仅 RESOLVER；`block.timestamp ≥ timestampEnd`；每次判定重置 `resolvedAt`；首次之后的每次判定（直接改判或撤销后再判定）计数，上限 3 次；事件带依据链接
- [x] 4.3 撤销：仅 RESOLVER，终裁前且仍有改判次数。应急改判：仅 FINALISER，截止后且终裁前，校验单一获胜结果、重置争议窗口、保留普通改判次数并发出带依据链接的独立事件。
- [x] 4.4 终裁：仅 FINALISER；`block.timestamp ≥ resolvedAt + DISPUTE_WINDOW`（immutable，发布部署 24h）
- [x] 4.5 超时结算：任何人；`timestampEnd + 7 days` 后且题目未判定（含撤销后）；同一交易以当前全部结果位掩码判定并终裁
- [x] 4.6 争议登记：接入去 V1 的 `FTDisputeRegistry`（仅已判定未终裁可登记）
- [x] 4.7 测试：截止前 1 秒判定被拒/截止时刻成功；窗口差 1 秒被拒/整点成功；改判重置计时；第 4 次改判被拒；撤销后再判定计入次数；同块改判先于终裁时终裁 revert；超时差 1 秒被拒/7 天成功/已判定时被拒/撤销后成功；超时结算中 treasury 种子 OT 参与分配、手续费不退；争议登记窗口内成功、窗口满未终裁时仍可登记且不阻止终裁、未判定时被拒；直接调 Controller 判定被拒

## 5. KismetRouter（trade-limits）

- [x] 5.1 基于去 V1 的 `FTRouterV2` 实现：集成方地址与 100 bps 费率为配置项，交易函数无相关参数；不支持嵌套抵押
- [x] 5.2 限额：按 msg.sender 与含两项手续费的实付总额计；单笔最低 1、上限 500、单市场累计 2000（测试网初值，治理可调）；买入要求 receiver == msg.sender；卖出按净回款扣减累计额、下限 0
- [x] 5.3 滑点与零回款：买入最少 OT、卖出最少回款（默认 ≥ 1 最小单位），所有卖出入口检查净回款 > 0
- [x] 5.4 事件：买入与卖出事件包含用户地址、市场、结果、实付/回款、两项手续费
- [x] 5.5 测试：最低额/单笔上限/累计上限/receiver 他人被拒；同块五笔独立交易逐笔累计（第五笔被拒）；同一批量调用（allowFailure=false）超限整批回滚且额度不变；allowFailure=true 时失败子调用不计额度；升级 Router 实现后额度保留；更换为新 Router 代理后额度从零开始（记录为已知行为）；卖出后额度恢复；滑点超限被拒；手续费金额（成本 100 → 1 与 1.01）；事件中用户地址正确

## 6. 治理、暂停与 ERC-20 路径（protocol-governance）

- [x] 6.1 角色：CREATOR、RESOLVER 给热钱包；FINALISER、GUARDIAN、UNPAUSER、OPERATOR、DEFAULT_ADMIN、ProxyAdmin owner 给高权限持有方；treasury 与集成方地址由高权限持有方持有；Router 限额、集成方、Badge 签名者、router 注册仅 DEFAULT_ADMIN 可调；adaptor 注册一次性设置
- [x] 6.2 确认实现合约无 `receive` 与 payable `fallback`（Transparent 代理转发 fallback 除外）
- [x] 6.3 测试：热钱包无法终裁、无法调整限额；拉黑矩阵（Mock USDC 支持黑名单）按实际资金流向断言：本笔交易需要向或从被拉黑地址转账的路径整体原子回滚（如默认费率下 treasury/集成方被拉黑时买入与卖出、付款人被拉黑时买入、卖出收款人被拉黑时卖出、领奖接收方被拉黑时领奖、无获胜供应且 treasury 被拉黑时领奖）；不涉及被拉黑地址转账的路径不受影响（如费用为 0、卖出收款人为他人、集成方被拉黑时直接领奖）；向市场、Controller 代理、Router 代理、Adaptor、Badge、DisputeRegistry 发送原生代币被拒（SSTORE2 数据合约除外）；暂停后买/卖/领奖被拒、UNPAUSER 恢复后成功；暂停期间终裁与超时结算成功；实现合约不可被初始化
- [x] 6.4 演练测试：模拟 Adaptor 缺陷导致题目卡死，高权限持有方经 ProxyAdmin 升级 Controller 实现修复该题，其余市场状态与资金不变

## 7. 逐市场偿付不变量

- [x] 7.1 不变量测试：处理器随机执行买入、卖出、判定、改判、终裁、超时结算、领奖、暂停/恢复；断言每个市场 `USDC 余额 ≥ totalMarketCap`、终裁后领奖总额 ≤ 奖池、全部领取后 `totalMarketCap == 0`（无外部转入时余额归零）

## 8. KismetBadge（tester-badge）

- [x] 8.1 实现 ERC-721 + ERC-5192（`locked` 恒 true、`Locked` 事件、`supportsInterface`）、转账与授权转账 revert、不存在 tokenId 查询 revert；EIP-712 领取（地址、类型、过期，域含 chainId 与合约地址），每地址每类型一枚，签名者可治理更换
- [x] 8.2 测试：有效签名成功；冒用、过期、篡改签名被拒；重复领取被拒；转账被拒；接口探测 0xb45a3c0e 返回 true

## 9. 部署、核对与交付物

- [x] 9.1 合约大小：所有合约运行码 ≤ 24 KiB（含 SSTORE2 存放 Market 创建码的数据合约 = 创建码 + 1 字节前缀）；初始化码 ≤ 48 KiB（EIP-3860）；超限则优化并记录
- [x] 9.2 Gas 实测：32 结果开市、32 结果"全部获胜"领奖，记录数值
- [x] 9.3 `script/Deploy.s.sol`：链接库 → 实现 → TransparentUpgradeableProxy（ProxyAdmin owner = 高权限持有方，构造时原子初始化）→ 注册 adaptor/router → 部署者临时授予自身 OPERATOR 并将 PowerCurve 加入白名单 → 配置参数（6 位 `collateralSeedMin`、手续费、限额、treasury、集成方）→ 角色授予（OPERATOR 等给高权限持有方）→ DEFAULT_ADMIN 两步移交 → 撤销部署者全部角色（含临时 OPERATOR）
- [x] 9.4 `script/Verify.s.sol` 核对链上角色持有者（含 OPERATOR）、ProxyAdmin owner、部署者无残留权限及关键参数。严格模式从部署首个区块分段查询四个合约的授权日志，拒绝名单外的当前持有者。将 SSTORE2 中的 Market 创建码哈希分别与本地默认编译产物及部署记录比对。
- [x] 9.5 导出 ABI 到 `contracts/abi/`，编写 `contracts/EVENTS.md` 事件清单（供索引器使用）
- [x] 9.6 发布版已部署到 Arc 测试网，部署记录为 `contracts/deployments/5042002.json`，12 个合约已在 Blockscout 验证源码。2026-12-08 已由 Safe 接受四项 `DEFAULT_ADMIN` 移交（controller `0xda09dd…0a3d`、router `0x027e58…ce5c`、adaptor `0xf1fe57…b08c`、badge `0x5c9ae7…2327`），严格核对 `Verify.s.sol` 通过；演练版四项移交同日一并接受。见 [README 操作手册](../../../contracts/README.md#safe-接受-arc-发布版管理员移交)。
- [ ] 9.7 独立短窗口演练版已部署，常规市场已完成开市、买卖、判定、Safe 终裁与领奖。超时市场已开市并完成买卖，待 2026-12-14 11:05:27 CST 后执行阶段 3 完成超时结算与领奖。交易哈希记录在 `contracts/deployments/5042002.drill-state.json`。见 [README 操作手册](../../../contracts/README.md#完成超时市场阶段-3)。
- [x] 9.8 用户确认 Arc 测试网沿用 42 上游 `deployments/56-core.json` 中的 `PowerCurve[0]`，种子门槛为 1 USDC。发布及演练部署记录与 README 已记录该配置。
- [x] 9.9 提供 Blockscout v2 验证脚本，按明确指定的广播回执生成参数，支持空跑、按间隔逐个提交及状态查询。已用两套实际回执空跑，并用离线接口测试核对请求与状态。

## 10. 收尾

- [x] 10.1 `forge test` 全部通过，`forge coverage` 摘要写入 README
- [x] 10.2 核对实现与 5 个能力规范全部场景一一对应；如有偏差，更新规范或实现
- [x] 10.3 更新 `docs/plans/2026-12-06-kismet-design.md` 待核实事项，记录已验证的瞬态存储与 Safe，以及用户确认的曲线参数。
