# Kismet 合约

市场合约基于 42 的 V2 源码。上游提交、逐文件复制清单和排除项详见 [UPSTREAM.md](UPSTREAM.md)。本工程采用 GPL-3.0-or-later，各文件以自身的 SPDX 许可头为准。详见 [LICENSE](LICENSE)。

## 目录结构

- `src/ft/` 保存 42 V2 市场、Controller、Router、PowerCurve、争议登记、Lens 和所需依赖。
- `src/probe/` 保存 Arc 测试网瞬态存储探测合约。
- `script/` 保存 Foundry 脚本。
- `lib/` 保存锁定版本的第三方依赖。

## 与 42 上游的差异

`FTRouterV2` 和 `FTDisputeRegistry` 的构造函数只接收 V2 Controller 地址。Router 的交易和批量领奖仅校验 V2 登记的市场。争议登记和查询仅校验 V2 题目。Router、Controller、市场工厂和 PowerCurve 通过 V2 接口读取原有的市场配置字段。

## 构建与测试

```sh
cd contracts
forge build
forge test
```

## Arc 测试网探测

设置 `ARC_TESTNET_RPC_URL` 为 Arc 测试网 RPC 地址，并在本地环境设置 `PRIVATE_KEY`。该私钥对应的测试账户需要有足够的测试 USDC 支付 Gas 和转账。将示例收款地址替换成自己控制的另一个测试账户。

```sh
cd contracts
recipient='替换成测试网收款地址'
forge script script/ArcEnvProbe.s.sol:ArcEnvProbe \
  --sig 'run(address)' "$recipient" \
  --rpc-url "$ARC_TESTNET_RPC_URL" --broadcast --slow --with-gas-price 20gwei
cast call 0x3600000000000000000000000000000000000000 \
  'balanceOf(address)(uint256)' "$recipient" --rpc-url "$ARC_TESTNET_RPC_URL"
```

脚本部署探测合约并调用一次 `checkTransientStorage`，在锁有效期间读取其值。脚本再通过 `0x3600000000000000000000000000000000000000` 的 USDC ERC-20 接口转出 0.01 USDC，读取并检查模拟交易前后的收款余额。广播交易时需用 `--with-gas-price` 将 `maxFeePerGas` 设为至少 20 gwei。链上实测以广播回执及收款地址的链上余额为准。

结论：待实测

## 发布版部署和核对

### 环境变量

地址由准备发布的操作方提供。部署者、热钱包和 Safe 使用三个不同地址。部署者需要支付 Arc 测试网 Gas。高权限持有方须为已初始化的 Safe v1.4.1，脚本核对 `masterCopy()` 与签名门槛至少为 2。确认 Safe 所有者和门槛可实际执行管理交易，并由高权限持有方控制两项收费地址。签名者只需提供徽章签名地址。私钥通过本机环境注入。

| 变量 | 用途和默认值 |
| --- | --- |
| `RPC_URL` | 传给发布、核对和演练命令的 RPC URL。发布使用 Arc 测试网（5042002），本地演练使用回环 RPC。 |
| `PRIVATE_KEY` | 必填，部署者私钥。仅 Deploy 的广播步骤读取。 |
| `HIGH_PRIV` | 必填，Safe 地址。持有两个 ProxyAdmin、`FINALISER`、`GUARDIAN`、`UNPAUSER`、`OPERATOR`，并接受四项 `DEFAULT_ADMIN`。 |
| `HOT_WALLET` | 必填，持有 `CREATOR` 和 `RESOLVER` 的热钱包地址。 |
| `TREASURY` | 必填，协议费和种子 OT 的接收地址。 |
| `INTEGRATOR` | 必填，集成费接收地址。 |
| `BADGE_SIGNER` | 必填，徽章授权的 EIP-712 签名者地址。 |
| `COLLATERAL` | 默认 Arc USDC `0x3600000000000000000000000000000000000000`。Arc 仅允许该地址，演练时传入 6 位 Mock USDC。 |
| `DISPUTE_WINDOW` | 争议窗口秒数，发布默认 `86400`。本地独立部署用 `60`。 |
| `ADMIN_DELAY` | Controller、Router 的管理员移交延迟秒数，默认 `86400`。Adaptor、Badge 的现有构造函数固定为 `86400`。 |
| `PROTOCOL_FEE_RATE` | 默认 `10000000000000000`。18 位定点，等于 1%。 |
| `INTEGRATOR_FEE_BPS` | 默认 `100`，等于 1%。 |
| `COLLATERAL_SEED_MIN` | 默认 `1000000`，等于 1 USDC。 |
| `MIN_BUY`、`MAX_BUY`、`MAX_PER_MARKET` | 默认 `1000000`、`500000000`、`2000000000`。分别为单笔最低、单笔最高、单用户单市场累计实付上限，均使用 6 位最小单位。 |
| `CURVE_C1`、`CURVE_C2` | 默认 `750000000000000000`、`2000000000000000000000000`。 |
| `CURVE_START`、`CURVE_TIME_KINK` | 默认 `8888888888888888888`、`500000000000000000`。 |
| `CURVE_TIME_EXPONENT`、`CURVE_GROWTH_C1` | 默认 `5000000000000000000`、`56700000000000000`。 |
| `CURVE_GROWTH_C2`、`CURVE_TICK` | 默认 `1590000000000000000`、`10000000000000000`。 |

曲线参数沿用 42 上游 `deployments/56-core.json` 的 `PowerCurve[0]`，与测试夹具一致。发布前由主持人确认曲线和种子门槛。Arc 测试网选用的 Safe 工厂为 `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`，singleton 为 `0x41675C099F32341bf84BFc5382aF534df5C7461a`。 [SafeProxy v1.4.1](https://github.com/safe-global/safe-smart-account/blob/v1.4.1/contracts/proxies/SafeProxy.sol) · [所有者与签名门槛](https://github.com/safe-global/safe-smart-account/blob/v1.4.1/contracts/base/OwnerManager.sol)

### 发布命令

在 `contracts/` 执行。广播命令适用于已准备好环境变量的 Arc 测试网发布。重新部署同一链前，先把已有的正式 JSON 和回执归档，并为独立演练保留对应部署记录。

```sh
forge build --force --sizes --offline
forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC_URL" --offline \
  --broadcast --slow --with-gas-price 20gwei
forge script script/Deploy.s.sol:Deploy --sig 'record()' --rpc-url "$RPC_URL" --offline
forge script script/Verify.s.sol:Verify --rpc-url "$RPC_URL" --offline
```

`run()` 部署 Registry 库、链接并部署 Controller 实现，并在代理构造时初始化 Controller 和 Router。完成注册、白名单、费率、角色配置后，部署者发起四项管理员移交并撤销临时 `OPERATOR`。`record()` 读取成功的广播回执，按实际最后一个部署区块生成 `deployments/<chainId>.json`，同时核对链上配置。JSON 包含地址、实现、ProxyAdmin、参数和 Market 创建码哈希。广播中断时先检查回执，再使用 Forge 的 `--resume` 继续该部署。

第三方可检出与部署相同的源码提交，使用该提交的 `foundry.toml` 默认配置在 `contracts/` 运行 `forge build --force --offline`。准备目标链的 `deployments/<chainId>.json` 和 RPC 地址后，运行 `forge script script/Verify.s.sol:Verify --rpc-url "$RPC_URL" --offline`。Verify 从 Controller 指定的 SSTORE2 数据合约读取 Market 创建码，与本地 `out/FTMarketV2.sol/FTMarketV2.json` 中的创建码独立比对 Keccak-256 哈希，同时核对部署记录中的哈希。任一比对不一致都会使核对失败。

待接受期间，Verify 输出每个合约的最早可接受时间戳，部署者暂持该合约的 `DEFAULT_ADMIN`。到期后，由 Safe 分别向 JSON 中的 `controller`、`router`、`adaptor`、`badge` 执行零金额的 `acceptDefaultAdminTransfer()`。该调用自动移除旧管理员。再次运行 Verify，应看到四项移交均完成，且部署者无协议角色。Verify 核对清单中的已知角色和配置。如需盘点额外治理变更，可从部署区块回放 [治理事件](EVENTS.md#权限代理与初始化)。

## 编译体积

Foundry 1.5.1、Solc 0.8.30、Cancun，使用 `forge build --force --sizes --offline`。Controller 及其救援实现与 Lens 使用 200 次优化，其余发布产物使用原有的 1,000,000 次优化。测试依赖树可同时生成 `.compact.json` 变体。`Deploy` 显式使用默认 Market 创建码，作为 Controller 实现的构造参数传入，由该实现构造 SSTORE2 数据合约。救援实现沿用现有 SSTORE2 数据，市场工厂逻辑与 Controller 存储布局沿用原有设计。 [Foundry 编译限制](https://getfoundry.sh/config/reference/solidity-compiler/#compilation-restrictions)

| 合约 | 运行码 B | Forge 初始化码 B | 运行码余量 B |
| --- | ---: | ---: | ---: |
| FTControllerV2 | 18,276 | 18,928 | 6,300 |
| ControllerRescueV2 | 18,858 | 19,468 | 5,718 |
| FTLensV2 | 20,178 | 20,206 | 4,398 |
| FTMarketV2 | 22,442 | 23,285 | 2,134 |
| KismetRouter | 18,336 | 18,709 | 6,240 |
| KismetAdaptor | 13,611 | 14,362 | 10,965 |
| KismetBadge | 12,412 | 14,017 | 12,164 |
| FTDisputeRegistry | 4,761 | 5,019 | 19,815 |
| PowerCurve | 16,213 | 21,664 | 8,363 |
| Registry | 12,330 | 12,382 | 12,246 |
| TransparentUpgradeableProxy | 1,460 | 4,160 | 23,116 |
| ProxyAdmin | 1,361 | 1,597 | 23,215 |
| SSTORE2 Market 数据合约 | 23,286 | 23,296 | 1,290 |

`forge build --sizes` 的初始化码列不计构造参数。按实际编码计，Controller 发布实现的初始化交易输入为 **42,288 B**。Controller 代理为 **4,448 B**，Router 代理为 **4,416 B**，Market 工厂 CREATE2 的初始化码为 **23,509 B**。SSTORE2 运行码为 **23,285 + 1 B**，末列按 24,576 B 限制计算。被检查的链上合约运行码和实际初始化码分别低于 24,576 B 和 49,152 B。

## 32 结果 Gas 与覆盖率

```sh
forge test --offline
forge test --offline --match-contract Market32GasTest -vv
forge coverage --report summary --offline
```

Gas 测试通过 Adaptor 开市，每个结果下种 10,000 OT。超时结算后，treasury 在一次 `claim` 中烧毁 32 个结果的种子 OT，测试断言奖池和 USDC 余额归零。测试依赖使用 compact 编译变体，使用 `gasleft()` 计算调用前后差值。发布配置额外在 Anvil 上广播相同场景，以回执 `gasUsed` 计量，包含交易开销和 Gas 退款。

| 场景 | Forge 测试调用 Gas | Anvil 发布配置回执 Gas |
| --- | ---: | ---: |
| 32 结果经 KismetAdaptor 开市 | 11,786,955 | 12,563,696 |
| 32 结果全部获胜后一次领取 | 608,248 | 510,514 |

Anvil 的超时结算交易另耗 **104,879 Gas**。开市、超时结算、领奖回执均为成功，领奖后奖池为零。对应交易依次为 `0x55314a9ae5fd32764412cda9d91587eda87664f1e605becf86e0e4bd59ec587e`、`0x8f2c9a72cee94c5279a612651a6fbd0e32178183edacbeaf904214c18aa20e81`、`0xb6335bc68cb040d145cf9cff9f55bef9c4975b3408f3e2aef520813da4ed4798`。

`forge test` 通过 **128/128** 项。覆盖率运行使用 Foundry 默认的覆盖率编译设置，128 项均通过。

| 覆盖维度 | 比例 | 覆盖数 / 总数 |
| --- | ---: | ---: |
| 行 | 60.97% | 1,556 / 2,552 |
| 语句 | 57.29% | 1,709 / 2,983 |
| 分支 | 30.95% | 156 / 504 |
| 函数 | 65.59% | 263 / 401 |

## 本地 Anvil 演练

以下命令使用 Foundry、Cast、Anvil 和 `jq`。先启动本地独立链，再在 `contracts/` 打开另一个终端执行后续命令。若 31337 已有部署记录，先复制归档并移出该文件，以免混用上次演练的地址。

```sh
anvil --host 127.0.0.1 --port 18546 --hardfork cancun
```

用 Anvil 公开助记词派生本地账户。序号 0 部署、1 开题与判定、2 接受管理权与终裁、3 交易、4 收协议费、5 收集成费、6 签徽章。

```bash
export RPC_URL=http://127.0.0.1:18546
anvil_words='test test test test test test test test test test test junk'
export PRIVATE_KEY="$(cast wallet private-key "$anvil_words" 0)"
export HOT_WALLET_KEY="$(cast wallet private-key "$anvil_words" 1)"
export FINALISER_KEY="$(cast wallet private-key "$anvil_words" 2)"
export TRADER_KEY="$(cast wallet private-key "$anvil_words" 3)"
export HOT_WALLET="$(cast wallet address --private-key "$HOT_WALLET_KEY")"
export HIGH_PRIV="$(cast wallet address --private-key "$FINALISER_KEY")"
export DRILL_TRADER="$(cast wallet address --private-key "$TRADER_KEY")"
export TREASURY="$(cast wallet address --mnemonic "$anvil_words" --mnemonic-index 4)"
export INTEGRATOR="$(cast wallet address --mnemonic "$anvil_words" --mnemonic-index 5)"
export BADGE_SIGNER="$(cast wallet address --mnemonic "$anvil_words" --mnemonic-index 6)"
export DISPUTE_WINDOW=60
deployer="$(cast wallet address --private-key "$PRIVATE_KEY")"

forge build --force --sizes --offline
export COLLATERAL="$(forge create test/utils/MockCollateral.sol:MockCollateral --offline \
  --rpc-url "$RPC_URL" --broadcast --unlocked --from "$deployer" --json \
  --constructor-args 'Mock USDC' mUSDC 6 | jq -er '.deployedTo')"

forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC_URL" --offline --broadcast --slow
forge script script/Deploy.s.sol:Deploy --sig 'record()' --rpc-url "$RPC_URL" --offline
forge script script/Verify.s.sol:Verify --rpc-url "$RPC_URL" --offline

advance() {
  cast rpc --rpc-url "$RPC_URL" evm_increaseTime "$1" >/dev/null
  cast rpc --rpc-url "$RPC_URL" evm_mine >/dev/null
}
advance 86401
for name in controller router adaptor badge; do
  target="$(jq -er ".addresses.$name" deployments/31337.json)"
  cast send --rpc-url "$RPC_URL" --unlocked --from "$HIGH_PRIV" \
    "$target" 'acceptDefaultAdminTransfer()'
done
forge script script/Verify.s.sol:Verify --rpc-url "$RPC_URL" --offline

for holder in "$HOT_WALLET" "$DRILL_TRADER"; do
  cast send --rpc-url "$RPC_URL" --unlocked --from "$deployer" \
    "$COLLATERAL" 'mint(address,uint256)' "$holder" 1000000000
done
now="$(cast block latest --field timestamp --rpc-url "$RPC_URL" | awk '{print $1}')"
export DRILL_START=$((now + 120))
export DRILL_END=$((now + 600))
export DRILL_ID='Kismet local 31337'

script/drill.sh 1
advance 121
script/drill.sh 1
advance 480
script/drill.sh 2
advance 61
script/drill.sh 3
advance 604800
script/drill.sh 3
```

- 阶段 1 在 `DRILL_START` 前开两个市场，开盘后再次运行阶段 1 完成交易。为两笔开市交易留出充分的上链时间，并从 `CreateNewMarket` 回执核对地址。如果开市实际晚于指定开盘时刻，工厂按实际时刻计算地址，可使用新的 `DRILL_ID` 与开盘时间重新演练。多笔交易广播中断时，检查回执并优先用 `forge script script/Drill.s.sol:Drill --sig 'run(uint8)' 1 --rpc-url "$RPC_URL" --broadcast --slow --resume` 恢复。
- 阶段 2 在截止后判定常规市场，要求演练交易者在两个市场均持有 OT。重跑只读取链上的原判定时间。争议窗口由链上的 `resolvedAt` 起算。
- 阶段 3 在争议期后终裁和领奖。Safe 部署省略 `FINALISER_KEY`，按脚本输出的地址和 calldata 提交零金额的多签交易，成功后重跑阶段 3 领奖。到截止后 7 天，再运行阶段 3 完成超时结算和领奖。真实网络应等待实际链上时间。
- 阶段脚本会输出本次广播成功的交易哈希。逐笔回执可在 `broadcast/Drill.s.sol/<chainId>/` 查看。开市、交易、判定、终裁和领奖分别独立广播。

| 演练变量 | 用途和默认值 |
| --- | --- |
| `RPC_URL`、`DRILL_START`、`DRILL_END`、`DRILL_ID`、`DRILL_TRADER` | 必填。RPC、开盘和截止 Unix 时间戳、唯一题目前缀和演练交易者地址。各阶段保持同一组值。 |
| `HOT_WALLET_KEY`、`TRADER_KEY` | 分别用于开市与判定、交易与领奖。须和部署时的热钱包、演练交易者匹配。 |
| `FINALISER_KEY` | 本地 EOA 终裁使用。默认 `0`，由 Safe 执行输出的终裁调用。 |
| `DRILL_SEED_OT`、`DRILL_SEED_ALLOWANCE` | 每结果种子 OT 默认 `10000000000000000000000`，两个市场的种子支出总上限默认 `100000000`，等于 100 USDC。 |
| `DRILL_BUY_BUDGET`、`DRILL_SELL_OT` | 单个市场的买入预算默认 `10000000`（10 USDC），常规市场卖出默认 `1000000000000000000`（1 OT）。 |
| `DRILL_EVIDENCE_URI` | 判定依据 URI，默认 `urn:kismet:drill`。 |

本地 31337 部署共 **28 笔**成功交易，正式记录的区块号为 **29**。Verify 在接受前报告四项待移交，在接受后报告四项均完成。阶段 2 重跑和模拟由 Safe 终裁均未重复广播。常规领奖到账 **9.154658 USDC**，超时领奖到账 **5.953216 USDC**。主要交易回执如下。

| 交易 | 区块 | 哈希 |
| --- | ---: | --- |
| 常规开市 | 40 | `0x0c27d15158e4a1393a959bcfe55bad788fce0a20a191bd115a9be5f50aa69406` |
| 超时开市 | 41 | `0xac486d17a01f8023129338e40b00122ef2bfade892c2a3c5dac2b518ff46e2ca` |
| 常规买入 | 45 | `0xc3be8ce78395421616c02d0cfb018c9e09de67b38374a2ff28f8ca4ed2980c5b` |
| 常规卖出 | 47 | `0x7f7878d2a4d75b970306aa32541608de22a45dd149f5efa8c4d65b8c01f8d3b3` |
| 超时市场买入 | 49 | `0xaa27cc90fffef6e08237ab978c83908ce31b81c2939c549d69a3359c39c75f2f` |
| 判定 | 52 | `0x4563d3c9002b734e54b25e1675355167ee64a41584c0c1af3171afddd887bfbd` |
| 终裁 | 54 | `0x2abe41411cd56dc33723e50fa6c089b214304a0799efeed455384c7c3b70ebc7` |
| 常规领奖 | 55 | `0xe628c8654d8d4516275a8285a4cddec6a91d488df1727cc271c1256fb7e7e7d2` |
| 超时结算 | 57 | `0xd93e97f2bf32eda0b37d9b658cff57d77d6c28008f364c19353b23e644ca445e` |
| 超时领奖 | 58 | `0xf91c3a8d823b55a5ab7c6b5a938e0288642aabff1d5fe5d21d1ef73d85029871` |

## 导出 ABI

```sh
script/export-abi.sh
```

生成的 ABI 在 [abi/](abi/)，事件语义、索引字段和发布地址口径见 [EVENTS.md](EVENTS.md)。
