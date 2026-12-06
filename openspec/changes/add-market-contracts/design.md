## Context

Kismet 第一版在 Arc 测试网上线 42 式事件市场。42 的合约（github.com/fortytwo-protocol/ft-contracts-public，GPL-3.0-or-later，三家审计）已实现结果代币（ERC-6909）、PowerCurve 联合曲线定价、奖池按比例结算、Router 与集成费。但公开仓库没有测试、没有快速轮次的结算 adaptor，并且：

- `QuestionV2` 的终裁不检查时间，判定可以在市场结束前发生，24 小时等待只在"标记争议后的人工终裁"路径存在；
- `FTControllerV2` 可被直接调用开市，`FTAdaptor` 的角色限制只覆盖自身入口；
- `FTMarketV2` 的 `mint/redeem` 任何人都能直接调用，前端或包装层的限额可被绕过；
- `ClockCurve` 的赎回可返回 0，Market 层不检查 0 回款。

Arc 特性：USDC 既是 18 位原生 gas，也是 6 位 ERC-20 接口（`0x3600…0000`），共享余额；确定性终局；同一时间戳可有多个区块；交易需 `maxFeePerGas ≥ 20 Gwei`；黑名单地址收付会 revert。

完整背景见 `docs/plans/2026-12-06-kismet-design.md`。

## Goals / Non-Goals

**Goals:**
- 在 Arc 测试网部署可用的事件市场合约：开市（含种子）、买入、卖出、判定、链上强制 24h 窗口、更正、终裁、超时结算、领奖。
- 交易入口唯一化并在链上强制限额与零回款保护。
- 角色与密钥分离；开市权限只给 KismetAdaptor。
- 6 位小数 USDC 适配并有 fuzz/不变量测试证明偿付安全。
- 早期测试者徽章合约。

**Non-Goals:**
- 30 秒快速轮次（`ClockCurve`、Blitz adaptor）。
- 用户自建市场、付费 NFT、代币与空投。
- 主网部署与安全审计（主网前必须审计）。
- 可升级代理之外的新治理机制（沿用 42 的 Governance 结构）。

## Decisions

### D1：fork 42 V2，而不是重写
- 选择：复制 42 V2 相关源码到 `contracts/src/ft/`，保留 GPL 头并在文件头标注"Modified by Kismet"，新合约放 `contracts/src/kismet/`。
- 理由：定价与结算数学已经三方审计；重写工作量大且风险更高。
- 备选：从零按文档重写（许可证自由，但慢且易错）；只做奖池不带曲线（与"照搬 42"目标不符）。

### D2：KismetAdaptor 继承 FTAdaptor 思路但独立实现窗口规则
- 在 Adaptor 层维护 `endTime`、`resolvedAt`、`answer`、`state`，并在调用 Controller 的判定/终裁前检查：
  - `resolve`：`block.timestamp ≥ endTime`；
  - `finalise`：`block.timestamp ≥ resolvedAt + 24h`；
  - `unresolve` 后再 `resolve` 重置 `resolvedAt`；
  - `refundTimeout`：`block.timestamp ≥ endTime + 7 days` 且未判定，以"全部结果"位掩码终裁。
- 理由：不改 `QuestionV2` 核心库，规则集中在我们自己的合约，易测试、易审计。
- 备选：修改 `QuestionV2.finalise` 加时间检查（会影响所有 adaptor 路径，改动面更大）。

### D3：Market 只接受 KismetRouter 调用
- 在 `FTMarketV2.mintCollateralToExactOt` / `redeemExactOtToCollateral` 增加 `msg.sender == router` 检查（router 地址由 Controller 注册，可治理更新）；`claim` 保持任何人可调用。
- 限额状态（单地址单市场累计净买入）存放在 KismetRouter。
- 理由：限额必须在链上不可绕过；Router 是天然的唯一入口。
- 备选：在 Market 内维护限额（侵入核心合约更深）；只在前端限额（可绕过，已被评审否决）。

### D4：卖出零回款在 Router 与 Market 双重保护
- Router 的 `minCollateralOut` 默认至少为 1（6 位最小单位）；Market 层回款为 0 时 revert。
- 理由：防止取整导致 OT 被烧毁且无回款。

### D5：6 位小数适配
- 沿用 42 的换算：曲线内部 18 位定点，出入口按 `10**collateralDecimals` 换算，买入上取整、卖出与手续费下取整（偏向奖池）。
- OT 保持 18 位；`collateralSeedMin` 以 6 位单位配置；曲线参数（c1/c2/start/tick）先沿用 `deployments/56-core.json`，测试后按 USDC 量级调整。
- 用差分测试比较"6 位抵押品"与"18 位抵押品"下同一操作的价值差，误差只允许取整级别且方向有利于奖池。

### D6：权限与密钥
- 角色：`QUESTION_CREATOR`、`QUESTION_RESOLVER`（机器人热钱包）；`QUESTION_FINALISER`、`GUARDIAN`、`DEFAULT_ADMIN`（多签；Arc 测试网若无 Safe，用离线冷钱包）。
- Controller 开市角色只授予 KismetAdaptor。
- 部署脚本最后一步撤销部署者的所有角色，并输出角色清单供核对。

### D7：只走 ERC-20 路径
- 所有收付使用 USDC ERC-20 接口；合约不实现 `receive`/`fallback` 收款。
- 理由：Arc 原生余额与 ERC-20 余额共享，混用会导致 18/6 位精度混乱。

### D8：KismetBadge
- ERC-721 + ERC-5192（`locked` 恒为 true），重写转账函数一律 revert。
- 领取：`claim(badgeType, expiry, signature)`，EIP-712 域包含 chainId 与合约地址；签名者为后端签名钥匙（可治理更换）；`claimed[address][badgeType]` 防重复。

### D9：工程与工具
- Foundry；依赖版本与 42 `foundry.lock` 对齐（forge-std、solady、OpenZeppelin 及 upgradeable）。
- 部署脚本 `script/Deploy.s.sol`，产出 `deployments/arc-testnet.json`；使用 Arc 浏览器验证源码。
- 部署与机器人交易统一设置 `maxFeePerGas ≥ 20 Gwei`。

## Risks / Trade-offs

- [42 代码未附测试，我们对其边界行为的理解可能有偏差] → 先写覆盖 42 原有行为的特征测试（characterization tests），再改代码。
- [瞬态存储（`ReentrancyGuardTransient`）在 Arc 的支持未经实测] → W1 首先在 Arc 测试网部署最小合约实测；不支持则替换为普通存储锁。
- [曲线参数沿用 BSC 值可能不适合测试网 USDC 量级] → 参数化部署，W1 末根据模拟调整。
- [GPL 义务] → `contracts/` 整体 GPL-3.0，部署即公开并验证；前端与服务不拷贝合约源码。
- [未审计] → 仅测试网；链上限额；偿付监控（下一变更）；主网前审计。
- [Arc 测试网无 Safe] → 冷钱包持高权限角色，私钥离线保存；主网前切换多签。
- [Market 增加调用方限制会改变 42 的可组合性] → 测试网阶段可接受；如需开放给第三方前端，可在 Router 层增加集成方白名单。

## Migration Plan

全新部署，无数据迁移。步骤：
1. 在 Arc 测试网部署瞬态存储与 USDC 转账实测合约，确认环境。
2. 部署 Controller → Curve → Market 工厂 → DisputeRegistry → KismetRouter → KismetAdaptor → KismetBadge，配置参数与角色，撤销部署者权限。
3. 浏览器验证源码，写入 `deployments/arc-testnet.json`。
4. 用脚本完成一次端到端演练：开市 → 买 → 卖 → 判定 → 24h 后终裁（测试可通过短窗口参数的独立测试部署验证）→ 领奖。
回滚：测试网直接重新部署新地址，并更新部署记录。

## Open Questions

- Arc 测试网是否有 Safe 部署（决定高权限角色用多签还是冷钱包）。
- 曲线参数的测试网取值（W1 模拟后确定）。
- 价格区间市场的判定依据来源（第一版由管理员按公开行情判定并附截图，链上不接预言机）。
