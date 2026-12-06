## 1. 工程与环境

- [ ] 1.1 创建 `contracts/` Foundry 工程，依赖版本与 42 `foundry.lock` 对齐（forge-std、solady、OpenZeppelin 及 upgradeable），配置 remappings 与 `foundry.toml`
- [ ] 1.2 复制 42 V2 相关源码到 `contracts/src/ft/`（Controller V2、Market V2、Router V2、PowerCurve 与 math、RedeemMathV2、DisputeRegistry、Integrator 及依赖库），保留 GPL 头并标注修改；确认不含 V1、ClockCurve、UMA/Cournot adaptor、AncillaryData
- [ ] 1.3 添加 `contracts/LICENSE`（GPL-3.0-or-later）与 `contracts/README.md`（来源、修改说明、构建与测试命令）
- [ ] 1.4 编写 Arc 测试网环境实测脚本：部署最小合约验证瞬态存储（`ReentrancyGuardTransient`）、USDC ERC-20 转账与 `maxFeePerGas ≥ 20 Gwei` 发送；记录结论（不支持瞬态存储则改用普通存储锁）
- [ ] 1.5 `forge build` 通过

## 2. 42 原有行为的特征测试

- [ ] 2.1 测试夹具：部署 Controller、PowerCurve、Market 工厂与 6 位小数 Mock USDC，提供开市、买、卖、判定、终裁、领奖的辅助函数
- [ ] 2.2 特征测试：买入价格随供应上升、卖出回款与赎回税、手续费（协议 1% + 集成 1%）流向
- [ ] 2.3 特征测试：奖池按获胜 OT 比例分配、非获胜 OT 领取为 0、重复领取被拒绝
- [ ] 2.4 Fuzz 差分测试：同一操作序列在 6 位与 18 位抵押品下价值差仅为取整级别且方向有利于奖池
- [ ] 2.5 不变量测试：合约 USDC ≥ Σ 未结算市场总市值；单市场领奖总额 ≤ 奖池

## 3. 交易入口与限额（trade-limits）

- [ ] 3.1 修改 `FTMarketV2`：`mintCollateralToExactOt` / `redeemExactOtToCollateral` 仅接受已注册的 KismetRouter 调用；回款为 0 时 revert
- [ ] 3.2 实现 `KismetRouter`（基于 `FTRouterV2`）：单笔最低额、单笔上限、单地址单市场累计净买入上限（卖出减少累计额），参数可治理调整
- [ ] 3.3 KismetRouter 滑点保护：买入最少获得 OT、卖出最少回款（默认至少 1 个最小单位）
- [ ] 3.4 测试：绕过 Router 被拒、低于最低额/超过单笔上限/累计超限被拒、滑点超限被拒、零回款卖出被拒且 OT 不变

## 4. 判定与争议窗口（market-resolution）

- [ ] 4.1 实现 `KismetAdaptor` 开市：仅开题角色，下种子单（种子成本 ≥ `collateralSeedMin`），记录 `endTime`
- [ ] 4.2 实现判定：仅判定角色、`block.timestamp ≥ endTime`、记录 `resolvedAt` 与依据链接、发出事件
- [ ] 4.3 实现更正：终裁前可撤销并重新判定，`resolvedAt` 重置
- [ ] 4.4 实现终裁：仅终裁角色、`block.timestamp ≥ resolvedAt + 24h`
- [ ] 4.5 实现超时结算：截止 7 天后未判定，任何地址可触发"全部结果获胜"终裁
- [ ] 4.6 接入 `FTDisputeRegistry`：终裁前任何地址可登记争议，不改变判定状态
- [ ] 4.7 测试：截止前判定被拒、窗口内终裁被拒、窗口后终裁成功、更正后重新计时、超时 6 天被拒/7 天成功、争议登记可查询

## 5. 权限与治理（protocol-governance）

- [ ] 5.1 配置角色：开题/判定给热钱包，终裁/GUARDIAN/超级管理员给多签或冷钱包；Controller 开市权限只授予 KismetAdaptor
- [ ] 5.2 确认所有合约无 `receive`/`fallback` 收款入口，只走 USDC ERC-20 路径
- [ ] 5.3 测试：热钱包无法终裁、绕过 Adaptor 开市被拒、暂停后买/卖/领奖被拒且恢复后正常、向合约发送原生代币被拒

## 6. 早期测试者徽章（tester-badge）

- [ ] 6.1 实现 `KismetBadge`：ERC-721 + ERC-5192 不可转让，EIP-712 签名领取（地址、类型、过期时间），每地址每类型限领一枚，签名者可治理更换
- [ ] 6.2 测试：有效签名领取成功、冒用签名被拒、过期签名被拒、重复领取被拒、转账与授权转账被拒

## 7. 部署与验证

- [ ] 7.1 编写 `script/Deploy.s.sol`：按 Controller → Curve → Market 工厂 → DisputeRegistry → KismetRouter → KismetAdaptor → KismetBadge 顺序部署，配置参数（6 位 `collateralSeedMin`、手续费、限额初值）与角色，最后撤销部署者权限并输出角色清单
- [ ] 7.2 部署到 Arc 测试网，写入 `contracts/deployments/arc-testnet.json`，在浏览器验证全部源码
- [ ] 7.3 编写演练脚本并在测试网执行：开市 → 买 → 卖 → 判定 → 终裁（短窗口参数的独立演练部署）→ 领奖，记录交易哈希
- [ ] 7.4 根据模拟与演练结果确定测试网曲线参数，更新部署记录与 README

## 8. 收尾

- [ ] 8.1 `forge test` 全部通过，`forge coverage` 输出覆盖率摘要并记录
- [ ] 8.2 核对实现与 5 个能力规范的全部场景一一对应；如有偏差，更新规范或实现
- [ ] 8.3 更新 `docs/plans/2026-12-06-kismet-design.md` 中的待核实事项（瞬态存储、Safe、曲线参数）
