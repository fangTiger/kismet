# Kismet 合约

市场合约基于 42 的 V2 源码。上游提交、逐文件复制清单和排除项详见 [UPSTREAM.md](UPSTREAM.md)。本工程采用 GPL-3.0-or-later，各文件以自身的 SPDX 许可头为准。详见 [LICENSE](LICENSE)。

## 目录结构

- `src/ft/` 保存 42 V2 市场、Controller、Router、PowerCurve、争议登记、Lens 和所需依赖。
- `src/probe/` 保存 Arc 测试网瞬态存储探测合约。
- `script/` 保存 Foundry 部署与核对脚本、Cast 演练、Safe 执行和 Blockscout 源码验证工具。
- `lib/` 保存锁定版本的第三方依赖。

## 与 42 上游的差异

`FTRouterV2` 和 `FTDisputeRegistry` 的构造函数只接收 V2 Controller 地址。Router 的交易和批量领奖仅校验 V2 登记的市场。争议登记和查询仅校验 V2 题目。Router、Controller、市场工厂和 PowerCurve 通过 V2 接口读取原有的市场配置字段。

`src/ft/FTRouterV2.sol` 仅供上游行为特征测试，不得部署为 Router。发布和演练均使用 `KismetRouter`。Verify 核对 Controller 的 Router 注册地址与 Router 实现的字节码。

普通改判每题最多 3 次。达到上限后，`unresolve` 以 `UnresolveCorrectionLimitReached` 拒绝撤销。终裁角色可在截止后、终裁前调用 `emergencyResolve(questionId, answer, evidenceUri)` 提交单一获胜结果。应急改判保留普通改判次数，重启争议窗口，并发出含依据链接的 `EmergencyResolved`。

## 构建与测试

```sh
cd contracts
forge build
forge test
```

## Arc 测试网探测

**1.5 项实测结论（2026-12-07，主持人验证）**

- Arc 支持 `ReentrancyGuardTransient`。探测合约 `0x903d20e6a7523012f7bd422fd4e8f356d90cea91` 的 `checkTransientStorage()` 调用成功，交易 `0x505ab34bffdaa7c837583bca687aecda2cfe0f34498322568e850f3498a839c7`。
- Arc USDC 的 ERC-20 转账可通过 `cast send` 执行，成功交易 `0x4a1097d357e3e1dfb0a77599ed989e96d2e3c3a8ba4608965027dd71ba45dacc`。
- `forge script` 的本地 EVM 模拟在 USDC 的 `transfer` 或 `transferFrom` 访问 Arc 原生预编译 `0x1800000000000000000000000000000000000000` 时以 `StackUnderflow` 回退。开市、买卖和领奖使用 `cast send`。`forge create` 在 Arc RPC 返回 `method not supported (-32601)`，部署单个合约可用 `cast send --create <bytecode>`。
- Arc 发布部署的本地广播回执记录了 30 gwei 的实际 Gas 单价。以下 Cast 示例沿用 30 gwei，可按 RPC 当前报价调整。

复测时由主持人提供 `ARC_TESTNET_RPC_URL`、有测试 USDC 的 `PRIVATE_KEY` 对应账户，以及自有测试收款地址 `PROBE_RECIPIENT`。

```bash
cd contracts
export RPC_URL="$ARC_TESTNET_RPC_URL" ETH_GAS_PRICE=30gwei ETH_PRIORITY_GAS_PRICE=1gwei
usdc=0x3600000000000000000000000000000000000000
probe_init=$(forge inspect --offline src/probe/ArcTransientStorageProbe.sol:ArcTransientStorageProbe bytecode)
probe=$(cast send --rpc-url "$RPC_URL" --private-key "$PRIVATE_KEY" --json --create "$probe_init" \
  | jq -er 'select(.status == "0x1") | .contractAddress')
cast send --rpc-url "$RPC_URL" --private-key "$PRIVATE_KEY" "$probe" 'checkTransientStorage()'
cast send --rpc-url "$RPC_URL" --private-key "$PRIVATE_KEY" "$usdc" \
  'transfer(address,uint256)' "$PROBE_RECIPIENT" 10000
cast call --rpc-url "$RPC_URL" "$usdc" 'balanceOf(address)(uint256)' "$PROBE_RECIPIENT"
```

## Arc 测试网部署结果

链 ID 为 `5042002`，抵押品为 6 位小数的测试网 USDC [`0x3600000000000000000000000000000000000000`](https://explorer.testnet.arc.io/address/0x3600000000000000000000000000000000000000)。发布版与演练版使用同一 Safe v1.4.1 [`0x2AcC8647eD5a741dF252B6A7FBA644bBe93e7Cbf`](https://explorer.testnet.arc.io/address/0x2AcC8647eD5a741dF252B6A7FBA644bBe93e7Cbf)，签名门槛为 **2/3**。Safe 拥有两套部署各自的两个 ProxyAdmin，并持有发布版的终裁等高权限角色。发布争议窗口为 **24 小时**，演练窗口为 **60 秒**。

### 合约地址

| 组件 | 发布版 | 演练版 |
| --- | --- | --- |
| Registry 链接库 | [`0x90357AfBa2aA745F7594fdAf8e24Fee8057EDAbB`](https://explorer.testnet.arc.io/address/0x90357AfBa2aA745F7594fdAf8e24Fee8057EDAbB) | [`0xabc50f1BB3459d4B0Fd9aFE4c6fFf8b103e7336b`](https://explorer.testnet.arc.io/address/0xabc50f1BB3459d4B0Fd9aFE4c6fFf8b103e7336b) |
| Controller 实现 | [`0x083efF7Da852C8Db84F86a530C84ecEbEAd36810`](https://explorer.testnet.arc.io/address/0x083efF7Da852C8Db84F86a530C84ecEbEAd36810) | [`0xa014de34f0e6F19695775d580845024250AFFcAe`](https://explorer.testnet.arc.io/address/0xa014de34f0e6F19695775d580845024250AFFcAe) |
| Controller 代理 | [`0xc35222B43B7b305C877E317119B544fE27aEd095`](https://explorer.testnet.arc.io/address/0xc35222B43B7b305C877E317119B544fE27aEd095) | [`0x7BD007D3Abdd7B7FceAFfe737661365A13D51853`](https://explorer.testnet.arc.io/address/0x7BD007D3Abdd7B7FceAFfe737661365A13D51853) |
| Controller ProxyAdmin | [`0xf022bbdf7605f98F07C720cB7bFa7aD7B064563e`](https://explorer.testnet.arc.io/address/0xf022bbdf7605f98F07C720cB7bFa7aD7B064563e) | [`0x874e19F790915a7A4FeF4BA7E3F3cf23f94B2f36`](https://explorer.testnet.arc.io/address/0x874e19F790915a7A4FeF4BA7E3F3cf23f94B2f36) |
| Router 实现 | [`0x01365E85fBa968b8172E9682a1cb31BF6d810238`](https://explorer.testnet.arc.io/address/0x01365E85fBa968b8172E9682a1cb31BF6d810238) | [`0xC71B154Eb543eff84bde6777e2B42D2E27eDa761`](https://explorer.testnet.arc.io/address/0xC71B154Eb543eff84bde6777e2B42D2E27eDa761) |
| Router 代理 | [`0x852A285f6BFb3F615Cfa83C49b835c34bb4A11eF`](https://explorer.testnet.arc.io/address/0x852A285f6BFb3F615Cfa83C49b835c34bb4A11eF) | [`0x5BafBb9bf62b94BeB677fD01Db975a1254e7Ba60`](https://explorer.testnet.arc.io/address/0x5BafBb9bf62b94BeB677fD01Db975a1254e7Ba60) |
| Router ProxyAdmin | [`0xD629D9135389C214091895F0e1E351408E122a0c`](https://explorer.testnet.arc.io/address/0xD629D9135389C214091895F0e1E351408E122a0c) | [`0x3f34bBcA591eFdAAf66f1825dD98117Ca4CB5eDb`](https://explorer.testnet.arc.io/address/0x3f34bBcA591eFdAAf66f1825dD98117Ca4CB5eDb) |
| KismetAdaptor | [`0xA93b6876824D3641Cfc1D01cEe941B71CD11a0E5`](https://explorer.testnet.arc.io/address/0xA93b6876824D3641Cfc1D01cEe941B71CD11a0E5) | [`0xab1118637C7f472E94283b9b8c3BfaE5f035e92e`](https://explorer.testnet.arc.io/address/0xab1118637C7f472E94283b9b8c3BfaE5f035e92e) |
| KismetBadge | [`0x30c9cDde0C9244DC868f2F163eAde30EB839Ce31`](https://explorer.testnet.arc.io/address/0x30c9cDde0C9244DC868f2F163eAde30EB839Ce31) | [`0x1D9C6F7603819Fd88c6404CE7511606fB5963211`](https://explorer.testnet.arc.io/address/0x1D9C6F7603819Fd88c6404CE7511606fB5963211) |
| PowerCurve | [`0xB658b30119bf6f4B39699c72a92342690eD61923`](https://explorer.testnet.arc.io/address/0xB658b30119bf6f4B39699c72a92342690eD61923) | [`0x46Be2902d4366c1504217C77BdF3A3A4F13b17A3`](https://explorer.testnet.arc.io/address/0x46Be2902d4366c1504217C77BdF3A3A4F13b17A3) |
| FTDisputeRegistry | [`0x67Ff5379916BC4972175F25DB1e642eb0cb5BFD0`](https://explorer.testnet.arc.io/address/0x67Ff5379916BC4972175F25DB1e642eb0cb5BFD0) | [`0x9Af315ab2B5E069F1b6bDf622c4621BA03eaFb3B`](https://explorer.testnet.arc.io/address/0x9Af315ab2B5E069F1b6bDf622c4621BA03eaFb3B) |
| FTLensV2 | [`0xf47F30fF748576F775a55641E9a70DBb18A76359`](https://explorer.testnet.arc.io/address/0xf47F30fF748576F775a55641E9a70DBb18A76359) | [`0x2AFa36d217faB93EdC7d34e4993393E92a7D008c`](https://explorer.testnet.arc.io/address/0x2AFa36d217faB93EdC7d34e4993393E92a7D008c) |
| Market 创建码数据合约（SSTORE2） | [`0xD8E59BB9B96fEC3F25764D42DFC5F895A6832B98`](https://explorer.testnet.arc.io/address/0xD8E59BB9B96fEC3F25764D42DFC5F895A6832B98) | [`0xa86f011D586726fc4d7ac4994d78c0Af30b79aa5`](https://explorer.testnet.arc.io/address/0xa86f011D586726fc4d7ac4994d78c0Af30b79aa5) |

发布记录为 [5042002.json](deployments/5042002.json)，配套使用[发布广播回执](broadcast/Deploy.s.sol/5042002/run-1796609521084.json)。演练记录为 [5042002.drill.json](deployments/5042002.drill.json)，配套使用[成功的演练广播回执](broadcast/Deploy.s.sol/5042002/run-1796611196313.json)。当前 `run-latest.json` 指向演练部署。

### 源码验证与工具链

主持人已在 Arc Blockscout 验证发布版 **12 个合约**，包括两个透明代理和两个 ProxyAdmin。Market 创建码数据合约保存 SSTORE2 字节数据，由严格核对脚本比对创建码哈希。演练版可使用对应回执单独提交验证。

Arc Blockscout 的创建交易与 `forge verify-contract` 的预检不兼容，公共 API 也有频率限制。源码验证使用 Blockscout v2 的 `POST /api/v2/smart-contracts/{addr}/verification/via/standard-input`。编译器为 `v0.8.30+commit.73712a01`。Controller 实现与 Lens 使用 `compact`（优化 200 次），Registry 及其他合约使用 `default`（优化 1,000,000 次），Controller 链接本次部署的 Registry。构造参数取自与部署地址对应的 CREATE 交易输入，先剥离匹配的本地创建码。两个代理使用 OpenZeppelin 的 `TransparentUpgradeableProxy` 源码，两个 ProxyAdmin 的构造参数为 Safe 地址。

在 `contracts/` 执行。空跑按每行一个 JSON 对象打印准备提交的参数。正式提交时去掉 `--dry-run`，按 `--interval` 指定的秒数间隔发送请求（默认 45 秒），最后查询每个地址的验证状态。一次处理两套部署时，在发布命令中附加 `--drill-deployment` 和 `--drill-receipt`。

```bash
script/verify-blockscout.sh --deployment deployments/5042002.json \
  --receipt broadcast/Deploy.s.sol/5042002/run-1796609521084.json --dry-run
script/verify-blockscout.sh --deployment deployments/5042002.drill.json \
  --receipt broadcast/Deploy.s.sol/5042002/run-1796611196313.json --dry-run
```

- Forge 的本地模拟无法执行 Arc USDC 预编译。开市、交易、结算及领奖使用 Cast。单合约部署遇到 `forge create` 的 `-32601` 时，使用 `cast send --create`。
- EIP-1559 交易同时设置 `ETH_GAS_PRICE` 和 `ETH_PRIORITY_GAS_PRICE`，优先费须小于或等于最大费用。演练使用 `40gwei` 和 `1gwei`。
- 公共 RPC 连续发交易时偶发 `-32601`、连接中断、TLS EOF 或 HTTP 429。两个脚本会有限次退避重试。广播重试先核对待确认交易及发送账户 nonce。仍待确认时按原参数续跑。

### 常规市场与超时市场

演练交易账户为 [`0xA7d5A412133A41D3Df32aB612A8f7853FfD878bf`](https://explorer.testnet.arc.io/address/0xA7d5A412133A41D3Df32aB612A8f7853FfD878bf)。常规市场地址为 [`0xf8a99752c8870b6e95c66dc41dfc530e3cec21da`](https://explorer.testnet.arc.io/address/0xf8a99752c8870b6e95c66dc41dfc530e3cec21da)，超时市场地址为 [`0x6faf356385af20c62f2402b042ae0a8181c1de4a`](https://explorer.testnet.arc.io/address/0x6faf356385af20c62f2402b042ae0a8181c1de4a)。授权、撤销授权和其他交易的完整记录见 [5042002.drill-state.json](deployments/5042002.drill-state.json)。

| 步骤 | 常规市场 | 超时市场 |
| --- | --- | --- |
| 开市 | [`0xb59490fc19007910663fa660f32c26622dc864d4eb0ecb368e1fbeb96eea1221`](https://explorer.testnet.arc.io/tx/0xb59490fc19007910663fa660f32c26622dc864d4eb0ecb368e1fbeb96eea1221) | [`0x2f0cd6322516a6eff527d90418be3c76f1c581d138c18d7cc4b15d34fcb50138`](https://explorer.testnet.arc.io/tx/0x2f0cd6322516a6eff527d90418be3c76f1c581d138c18d7cc4b15d34fcb50138) |
| 买入 | [`0x17b79ef7b56195cc6e623bca75de7d5070a8262025b26b79e0553fa366f825eb`](https://explorer.testnet.arc.io/tx/0x17b79ef7b56195cc6e623bca75de7d5070a8262025b26b79e0553fa366f825eb) | [`0x8be1b4a18e0194e9e23376a0127fb5762ea7b1ca9c2316ed56959230e6328281`](https://explorer.testnet.arc.io/tx/0x8be1b4a18e0194e9e23376a0127fb5762ea7b1ca9c2316ed56959230e6328281) |
| 卖出 | [`0x0d86d95ad8cf28ef4a0e3b7cc06715caf193ee4522024b269127f978c98895ff`](https://explorer.testnet.arc.io/tx/0x0d86d95ad8cf28ef4a0e3b7cc06715caf193ee4522024b269127f978c98895ff) | [`0x238bcd6ff80c2a925f6aa546121df074c61d824e91af665f3872210d662103fd`](https://explorer.testnet.arc.io/tx/0x238bcd6ff80c2a925f6aa546121df074c61d824e91af665f3872210d662103fd) |
| 判定 | [`0x2eec23dc03179401da3fb03b49223a7804b50528401812bb51247a4aada532b7`](https://explorer.testnet.arc.io/tx/0x2eec23dc03179401da3fb03b49223a7804b50528401812bb51247a4aada532b7) | — |
| Safe 终裁 | [`0x5af5d2d53bf6e051c4ca2a99d2f871e26e21646f101fbf1531d0daa1a84a93b3`](https://explorer.testnet.arc.io/tx/0x5af5d2d53bf6e051c4ca2a99d2f871e26e21646f101fbf1531d0daa1a84a93b3) | — |
| 领奖 | [`0x09edf7453f64558f738399d9a95302dbbd72500ce490509ac5967a142e17432c`](https://explorer.testnet.arc.io/tx/0x09edf7453f64558f738399d9a95302dbbd72500ce490509ac5967a142e17432c) | — |

主持人在 Arc 测试网确认，常规市场终裁回执包含 Safe 的 `ExecutionSuccess`，交易者领奖 **1.357131 USDC**。超时市场已开市并完成买卖，待链上时间达到 **2026-12-14 11:05:27 CST（北京时间，Unix `1797217527`）** 后执行阶段 3，完成超时结算和领奖。对应 OpenSpec 任务为 9.7。

| 实际演练参数 | 值 |
| --- | --- |
| 演练 ID | `Kismet Arc drill 1796611227` |
| 开盘、常规截止、超时市场截止（Unix 秒） | `1796611527`、`1796612427`、`1796612727` |
| 每个结果的种子 `DRILL_SEED_OT` | `3000000000000000000000`（3,000 OT，约 1.23 USDC/市场） |
| 单市场种子授权上限 `DRILL_SEED_ALLOWANCE` | `2000000`（2 USDC） |
| 单市场买入预算 `DRILL_BUY_BUDGET` | `1500000`（1.5 USDC） |
| 每次卖出 `DRILL_SELL_OT` | `1000000000000000000`（1 OT） |
| `ETH_GAS_PRICE` / `ETH_PRIORITY_GAS_PRICE` | `40gwei` / `1gwei` |

两套部署的曲线均采用用户确认的 42 上游 `deployments/56-core.json` 中 `PowerCurve[0]`。链上种子门槛 `collateralSeedMin` 为 `1000000`（1 USDC），曲线参数见部署记录和[部署变量](#环境变量)。对应 OpenSpec 任务 9.8 已完成。

### Safe 接受 Arc 发布版管理员移交

对应 OpenSpec 任务 9.6。部署和源码验证已完成。主持人在 **2026-12-08 10:12 CST（北京时间）** 后接受四项 `DEFAULT_ADMIN` 移交并执行严格核对。先通过本机环境注入任意两名当前 Safe owner 的私钥和有 Gas 资金的执行者私钥，然后在 `contracts/` 运行。执行者可以是其中一名 owner。中间核对会打印各合约可接受移交的最早时间戳。

```bash
(
  set +x
  set -euo pipefail
  : "${SAFE_OWNER_1_PRIVATE_KEY:?请注入第一名 owner 的私钥}"
  : "${SAFE_OWNER_2_PRIVATE_KEY:?请注入第二名 owner 的私钥}"
  : "${SAFE_EXECUTOR_PRIVATE_KEY:?请注入执行者的私钥}"
  export SAFE_OWNER_1_PRIVATE_KEY SAFE_OWNER_2_PRIVATE_KEY SAFE_EXECUTOR_PRIVATE_KEY
  export RPC_URL="${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}"
  export ETH_GAS_PRICE=40gwei ETH_PRIORITY_GAS_PRICE=1gwei
  test "$(cast chain-id --rpc-url "$RPC_URL")" = 5042002
  forge script script/Verify.s.sol:Verify --sig 'intermediate()' --rpc-url "$RPC_URL" --offline

  release=deployments/5042002.json
  safe=$(jq -er '.config.highPriv' "$release")
  accept=$(cast calldata 'acceptDefaultAdminTransfer()')
  safe_args=(--rpc-url "$RPC_URL" --safe "$safe" --owner-key SAFE_OWNER_1_PRIVATE_KEY
    --owner-key SAFE_OWNER_2_PRIVATE_KEY --executor-key SAFE_EXECUTOR_PRIVATE_KEY)
  lower() { tr '[:upper:]' '[:lower:]' <<<"$1"; }

  for name in controller router adaptor badge; do
    target=$(jq -er --arg name "$name" '.addresses[$name]' "$release")
    admin=$(cast call --rpc-url "$RPC_URL" "$target" 'defaultAdmin()(address)')
    if [[ $(lower "$admin") == "$(lower "$safe")" ]]; then continue; fi
    pending=$(cast call --rpc-url "$RPC_URL" "$target" 'pendingDefaultAdmin()(address,uint48)')
    pending_owner=$(awk 'NR == 1 {print $1}' <<<"$pending")
    schedule=$(awk 'NR == 2 {print $1}' <<<"$pending")
    now=$(cast block latest --rpc-url "$RPC_URL" --json | jq -er '.timestamp' | cast to-dec)
    if [[ $(lower "$pending_owner") != "$(lower "$safe")" || ! $schedule =~ ^[1-9][0-9]*$ ]] ||
      (( now <= schedule )); then
      printf '%s 的移交地址或链上接受时间尚未满足\n' "$name" >&2
      exit 1
    fi
    script/safe-exec.sh "${safe_args[@]}" --to "$target" --data "$accept"
  done
  forge script script/Verify.s.sol:Verify --rpc-url "$RPC_URL" --offline
)
```

`safe-exec.sh` 默认发送零金额的 Safe 调用。`--value` 指定 Safe 从自身余额转出的金额，单位是 wei。实发时工具校验外层交易状态和同一 Safe 交易哈希的 `ExecutionSuccess`。待确认记录默认保存在 `deployments/<chainId>.<executor>.safe-exec.pending.json`，可通过 `SAFE_EXEC_STATE_DIR` 指定目录。如果脚本报告待确认，用原命令和同一执行者恢复该笔操作。如果显示 `ExecutionFailure` 或交易回退，先核对目标、当前权限与 Safe nonce，再重试。

`--operation call` 为默认操作。批量终裁时使用后台导出的 calldata 和 `--operation delegatecall`，目标必须是 MultiSendCallOnly v1.4.1（`0x9641d764fc13c8B624c04430C7356C1C7C8102e2`）。导出命令附带 `--expect-safe-nonce` 和 `--expect-safe-tx-hash`，脚本签名前会对照实时 nonce 和交易哈希。后台标记导出失效后，使用最新命令重新签名。

### 完成超时市场阶段 3

到 **2026-12-14 11:05:27 CST（北京时间，Unix `1797217527`）** 后运行。保留现有演练部署和状态文件，通过本机环境注入原演练的 `HOT_WALLET_KEY` 和 `DRILL_TRADER_PRIVATE_KEY`。脚本启动时会核对热钱包和交易者地址。常规市场已完成终裁和领奖，继续本轮阶段 3 只需要这两个账户。

在 `contracts/` 执行以下命令。最后的检查要求状态文件包含超时结算和领奖两笔交易。

```bash
(
  set +x
  set -euo pipefail
  : "${HOT_WALLET_KEY:?请注入原演练热钱包的私钥}"
  : "${DRILL_TRADER_PRIVATE_KEY:?请注入原演练交易账户的私钥}"
  export HOT_WALLET_KEY DRILL_TRADER_PRIVATE_KEY
  export RPC_URL="${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}"
  export ETH_GAS_PRICE=40gwei ETH_PRIORITY_GAS_PRICE=1gwei
  export DRILL_ID='Kismet Arc drill 1796611227'
  export DRILL_START=1796611527 DRILL_END=1796612427 DRILL_TIMEOUT_END=1796612727
  export DRILL_SEED_OT=3000000000000000000000 DRILL_SEED_ALLOWANCE=2000000
  export DRILL_BUY_BUDGET=1500000 DRILL_SELL_OT=1000000000000000000
  test "$(cast chain-id --rpc-url "$RPC_URL")" = 5042002
  state=deployments/5042002.drill-state.json
  DRILL_TRADER=$(jq -er '.config.trader' "$state")
  export DRILL_TRADER
  now=$(cast block latest --rpc-url "$RPC_URL" --json | jq -er '.timestamp' | cast to-dec)
  if (( now < 1797217527 )); then
    printf '链上时间尚未到达超时结算边界 1797217527\n' >&2
    exit 1
  fi
  script/arc-drill.sh 3
  jq -e '.transactions | select(.timeout_settle and .timeout_claim)
    | {timeout_settle, timeout_claim}' "$state"
)
```

### Arc Cast 演练

演练读取 `deployments/5042002.drill.json`。若该记录尚未准备，由主持人使用[部署变量](#环境变量)配置单独演练部署。在已有演练部署时直接从阶段 1 开始。`Deploy` 脚本用于部署及注册，市场操作走 Cast。

```bash
# 在 contracts/ 运行。部署前设置 PRIVATE_KEY、HIGH_PRIV、HOT_WALLET、TREASURY、INTEGRATOR 和 BADGE_SIGNER。
export RPC_URL="$ARC_TESTNET_RPC_URL" ETH_GAS_PRICE=30gwei ETH_PRIORITY_GAS_PRICE=1gwei
DRILL_DEPLOYMENT=true DISPUTE_WINDOW=60 forge script script/Deploy.s.sol:Deploy \
  --rpc-url "$RPC_URL" --offline --broadcast --slow --with-gas-price "$ETH_GAS_PRICE"
DRILL_DEPLOYMENT=true forge script script/Deploy.s.sol:Deploy --sig 'record()' --rpc-url "$RPC_URL" --offline

# 主持人设置 DRILL_ID、DRILL_START、DRILL_END、DRILL_TIMEOUT_END、DRILL_EVIDENCE_URI 及下表中所需私钥变量。
script/arc-drill.sh 1  # 开盘前，热钱包开两个市场
script/arc-drill.sh 1  # 开盘后、任一市场截止前，交易者在各市场买卖一笔
script/arc-drill.sh 2  # 常规市场截止后，热钱包附依据判定
script/arc-drill.sh 3  # 阶段 2 输出的终裁时间到达后，Safe 终裁并由交易者领奖
script/arc-drill.sh 3  # 超时市场截止满七天后，结算并领奖
jq '.markets, .transactions' deployments/5042002.drill-state.json
```

| 演练变量 | 主持人提供的值 |
| --- | --- |
| `RPC_URL` | Arc RPC，由 `ARC_TESTNET_RPC_URL` 传入。 |
| `DRILL_ID`、`DRILL_START`、`DRILL_END`、`DRILL_TIMEOUT_END` | 唯一演练名称、共同开盘时间、常规市场截止时间及超时市场截止时间。时间均为 Unix 秒，各阶段保持同一组值。 |
| `DRILL_EVIDENCE_URI` | 阶段 2 所用的判定依据链接。 |
| `HOT_WALLET_KEY` | 演练部署指定的热钱包私钥。该账户需持有种子 USDC 和 Gas。 |
| `DRILL_TRADER_PRIVATE_KEY` | 主持人提供的独立测试账户私钥，需持有交易 USDC 和 Gas。变量未设置时，可将主持人已有的独立账户私钥注入该变量。请勿复用 `BADGE_SIGNER_PRIVATE_KEY`、热钱包或部署者，也无需生成或写入 `.env`。 |
| `SAFE_OWNER_1_PRIVATE_KEY`、`SAFE_OWNER_2_PRIVATE_KEY`、`SAFE_EXECUTOR_PRIVATE_KEY` | 两名 Safe owner 与执行者，阶段 3 使用。可通过 `DRILL_SAFE_OWNER_1_ENV`、`DRILL_SAFE_OWNER_2_ENV` 和 `DRILL_SAFE_EXECUTOR_ENV` 改用其他环境变量名。 |
| `DRILL_SEED_OT`、`DRILL_SEED_ALLOWANCE` | 可选。每个结果的种子默认 10,000 OT，每个市场的种子支出上限默认 50 USDC（`50000000`）。 |
| `DRILL_BUY_BUDGET`、`DRILL_SELL_OT` | 可选。每个市场默认用 10 USDC（`10000000`）预算买入，并卖出 1 OT（`1000000000000000000`）。自定义金额用最小单位表示，须满足链上 Router 限额和曲线 tick。 |

阶段 1 需要为开市留出上链时间。中断后以同一参数重跑，脚本读取 `deployments/5042002.drill-state.json`，找回待处理回执并跳过已完成的交易。每条链同一时刻运行一个演练进程。如果进程被强制终止且留下 `.drill-state.json.lock` 目录，确认该进程已退出后，可用 `rmdir` 清除空锁目录再重跑。开启新一轮演练前先归档状态文件，并更换 `DRILL_ID` 与时间。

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
| `COLLATERAL` | 默认 Arc USDC `0x3600000000000000000000000000000000000000`。Arc 仅允许该地址，本地 Anvil 使用 6 位 Mock USDC。 |
| `DRILL_DEPLOYMENT` | 默认为 `false`。演练在 Deploy 广播和 `record()` 两步均显式设成 `true`。 |
| `DISPUTE_WINDOW` | 争议窗口秒数。发布固定 `86400`，演练要求大于零且短于 24 小时，以下示例用 `60`。 |
| `ADMIN_DELAY` | Controller、Router 的管理员移交延迟秒数，默认 `86400`。Adaptor、Badge 的现有构造函数固定为 `86400`。 |
| `VERIFY_LOG_BLOCK_SPAN` | 严格核对每次查询覆盖的区块数，默认 `10000`。RPC 限制更低时设置较小的正整数。 |
| `PROTOCOL_FEE_RATE` | 默认 `10000000000000000`。18 位定点，等于 1%。 |
| `INTEGRATOR_FEE_BPS` | 默认 `100`，等于 1%。 |
| `COLLATERAL_SEED_MIN` | 默认 `1000000`，等于 1 USDC。 |
| `MIN_BUY`、`MAX_BUY`、`MAX_PER_MARKET` | 默认 `1000000`、`500000000`、`2000000000`。分别为单笔最低、单笔最高、单用户单市场累计实付上限，均使用 6 位最小单位。 |
| `CURVE_C1`、`CURVE_C2` | 默认 `750000000000000000`、`2000000000000000000000000`。 |
| `CURVE_START`、`CURVE_TIME_KINK` | 默认 `8888888888888888888`、`500000000000000000`。 |
| `CURVE_TIME_EXPONENT`、`CURVE_GROWTH_C1` | 默认 `5000000000000000000`、`56700000000000000`。 |
| `CURVE_GROWTH_C2`、`CURVE_TICK` | 默认 `1590000000000000000`、`10000000000000000`。 |

曲线参数沿用 42 上游 `deployments/56-core.json` 的 `PowerCurve[0]`，与测试夹具及用户确认的发布设置一致，种子门槛为 1 USDC。Arc 测试网选用的 Safe 工厂为 `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`，singleton 为 `0x41675C099F32341bf84BFc5382aF534df5C7461a`。 [SafeProxy v1.4.1](https://github.com/safe-global/safe-smart-account/blob/v1.4.1/contracts/proxies/SafeProxy.sol) · [所有者与签名门槛](https://github.com/safe-global/safe-smart-account/blob/v1.4.1/contracts/base/OwnerManager.sol)

### 发布命令

在 `contracts/` 执行。广播命令适用于已准备好环境变量的 Arc 测试网发布。每次广播后立即运行对应的 `record()`，它使用该链最近一次 Deploy 广播回执，并核对回执里的 Controller 和 Router 地址。重新部署同一模式前，先把该模式的正式 JSON 和回执归档。

```sh
forge build --force --sizes --offline
DRILL_DEPLOYMENT=false DISPUTE_WINDOW=86400 forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC_URL" --offline \
  --broadcast --slow --with-gas-price 20gwei
DRILL_DEPLOYMENT=false forge script script/Deploy.s.sol:Deploy --sig 'record()' --rpc-url "$RPC_URL" --offline
forge script script/Verify.s.sol:Verify --sig 'intermediate()' --rpc-url "$RPC_URL" --offline
```

`run()` 部署 Registry 库、链接并部署 Controller 实现，并在代理构造时初始化 Controller 和 Router。完成注册、白名单、费率、角色配置后，部署者发起四项管理员移交并撤销临时 `OPERATOR`。`record()` 根据成功回执写入首个区块 `startBlock` 和最后一个区块 `blockNumber`，并核对链上配置。JSON 包含地址、实现、ProxyAdmin、参数和 Market 创建码哈希。发布记录为 `deployments/<chainId>.json`，演练记录为 `deployments/<chainId>.drill.json`。Arc 对应 `deployments/5042002.json` 和 `deployments/5042002.drill.json`。旧记录若缺少 `startBlock`，须从对应的成功回执补上首个区块。广播中断时先检查回执，再使用 Forge 的 `--resume` 继续该部署。

待接受期间，`intermediate()` 输出每个合约的最早可接受时间戳，部署者暂持该合约的 `DEFAULT_ADMIN`。到期后，由 Safe 分别向 JSON 中的 `controller`、`router`、`adaptor`、`badge` 执行零金额的 `acceptDefaultAdminTransfer()`。四项移交完成后，运行默认严格核对。

```sh
forge script script/Verify.s.sol:Verify --rpc-url "$RPC_URL" --offline
```

严格核对要求四项移交均已接受，发布争议窗口为 24 小时。Verify 从 `startBlock` 到本次核对区块，按 `VERIFY_LOG_BLOCK_SPAN` 分段查询 Controller、Router、Adaptor、Badge 的 `RoleGranted` 日志。脚本用 `hasRole` 确认每项历史授权是否仍有效。有效授权超出对应合约的预期名单时，报错列出持有者地址、角色哈希和合约地址。 [治理事件](EVENTS.md#权限代理与初始化)

第三方可用相同源码、Solc 版本及 `foundry.toml` 默认配置，在 `contracts/` 运行 `forge build --force --offline` 后执行 Verify。脚本从 Controller 指定的 SSTORE2 数据合约读取 Market 创建码，将其 Keccak-256 哈希分别与本地 `FTMarketV2` 创建码和部署记录比对。

运行码核对覆盖 Controller 和 Router 的代理实现，以及 Adaptor、Badge、DisputeRegistry 和 PowerCurve。Verify 读取产物中的 `deployedBytecode.object`，用部署记录中的 Registry 地址填入 Controller 的库链接占位符。它将链上运行码中 `immutableReferences` 标记的字节清零，检查同一 immutable 的所有副本一致，再对等长字节码比对 Keccak-256，包含编译器元数据。脚本还核对 Router、Adaptor、DisputeRegistry 绑定的 Controller、Adaptor 窗口、PowerCurve 构造参数和 Market 数据合约地址。

## 部署 Blitz

在 `contracts/` 执行。主持人在本机为价格签名者和 Guardian 分别生成专用账户，并将私钥保存在加密 keystore 中。将输出的公开地址分别赋给 `BLITZ_SIGNER` 和 `BLITZ_GUARDIAN`。以下以已有的本机 keystore 目录 `BLITZ_KEYSTORE_DIR` 为例。

```sh
cast wallet new "$BLITZ_KEYSTORE_DIR" blitz-signer
cast wallet new "$BLITZ_KEYSTORE_DIR" blitz-guardian
```

在 `deployments/5042002.json` 的 `config` 中补齐 `guardian` 和 `safeOwners`。`guardian` 填专用 Guardian 地址，`safeOwners` 填现有 Safe 的三个所有者地址。确认 `highPriv` 指向该 2/3 Safe v1.4.1，`deployer` 对应广播账户，已有 `hotWallet`、`badgeSigner`、`treasury`、`integrator` 和 `collateral` 与发布记录一致。价格签名者应使用独立地址，与上述角色、Guardian 和脚本调用者分离。

首次部署时，通过已导入 Foundry keystore 的 `arc-deployer` 账户广播。

```sh
export RPC_URL=https://rpc.testnet.arc.io
forge script script/DeployBlitz.s.sol:DeployBlitz --sig 'run(address,address)' \
  "$BLITZ_SIGNER" "$BLITZ_GUARDIAN" --account arc-deployer --rpc-url "$RPC_URL" \
  --offline --broadcast --slow
```

成功广播后，使用该笔部署的原始签名者和 Guardian 地址生成清单。已部署的合约可直接执行此步。包装脚本依赖 `jq`、Cast 和 Forge，默认使用 Arc 测试网公共 RPC，可通过 `RPC_URL` 指定其他 Arc 测试网节点。

```sh
script/deploy-blitz.sh record "$BLITZ_SIGNER" "$BLITZ_GUARDIAN"
```

包装脚本从 `broadcast/DeployBlitz.s.sol/5042002/run-latest.json` 取交易哈希，通过 RPC 核对 CREATE 交易、构造输入、区块和成功回执。随后 Forge 核对本地回执、Safe、构造事件、含不可变量的运行时代码和当前默认参数，写入 `deployments/5042002.blitz.json`。记录步骤只需公开地址和 RPC。

在 `contracts/` 运行 `bash -n script/deploy-blitz.sh` 检查语法，或运行 `bash test/deploy-blitz-integration.sh` 在本地 Anvil 验证广播、重试和清单生成。

## 编译体积

Foundry 1.5.1、Solc 0.8.30、Cancun，使用 `forge build --force --sizes --offline`。Controller 及其救援实现与 Lens 使用 200 次优化，其余发布产物使用原有的 1,000,000 次优化。测试依赖树可同时生成 `.compact.json` 变体。Deploy 和 Verify 均从默认发布产物读取核对所用的字节码。`Deploy` 显式使用默认 Market 创建码，作为 Controller 实现的构造参数传入，由该实现构造 SSTORE2 数据合约。救援实现沿用现有 SSTORE2 数据，市场工厂逻辑与 Controller 存储布局沿用原有设计。 [Foundry 编译限制](https://getfoundry.sh/config/reference/solidity-compiler/#compilation-restrictions)

| 合约 | 运行码 B | Forge 初始化码 B | 运行码余量 B |
| --- | ---: | ---: | ---: |
| FTControllerV2 | 18,276 | 18,928 | 6,300 |
| ControllerRescueV2 | 18,858 | 19,468 | 5,718 |
| FTLensV2 | 20,178 | 20,206 | 4,398 |
| FTMarketV2 | 22,442 | 23,285 | 2,134 |
| KismetRouter | 18,355 | 18,728 | 6,221 |
| KismetAdaptor | 14,047 | 14,805 | 10,529 |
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
forge build --offline
forge coverage --report summary --offline
```

Gas 测试通过 Adaptor 开市，每个结果下种 10,000 OT。超时结算后，treasury 在一次 `claim` 中烧毁 32 个结果的种子 OT，测试断言奖池和 USDC 余额归零。测试依赖使用 compact 编译变体，使用 `gasleft()` 计算调用前后差值。上一轮发布配置在 Anvil 上广播了相同场景，以回执 `gasUsed` 计量，包含交易开销和 Gas 退款。

| 场景 | Forge 测试调用 Gas | Anvil 发布配置回执 Gas |
| --- | ---: | ---: |
| 32 结果经 KismetAdaptor 开市 | 11,786,955 | 12,563,696 |
| 32 结果全部获胜后一次领取 | 608,248 | 510,514 |

上一轮 Anvil 的超时结算交易另耗 **104,879 Gas**。开市、超时结算、领奖回执均为成功，领奖后奖池为零。对应交易依次为 `0x55314a9ae5fd32764412cda9d91587eda87664f1e605becf86e0e4bd59ec587e`、`0x8f2c9a72cee94c5279a612651a6fbd0e32178183edacbeaf904214c18aa20e81`、`0xb6335bc68cb040d145cf9cff9f55bef9c4975b3408f3e2aef520813da4ed4798`。

`forge test --offline` 和覆盖率运行均通过 **153/153** 项。覆盖率运行使用 Foundry 默认的覆盖率编译设置，部署测试读取 `forge build` 生成的发布产物。

| 覆盖维度 | 比例 | 覆盖数 / 总数 |
| --- | ---: | ---: |
| 行 | 62.14% | 1,612 / 2,594 |
| 语句 | 58.58% | 1,775 / 3,030 |
| 分支 | 33.20% | 171 / 515 |
| 函数 | 67.72% | 279 / 412 |

## 本地 Anvil Cast 演练

安装 pnpm 工作区依赖后，在仓库根目录运行下列命令。测试脚本在临时目录启动独立的 Anvil，使用公开测试助记词和 6 位 Mock USDC。默认使用回环端口 `18548`，可设置 `ANVIL_DRILL_PORT`。加上 `KEEP_DRILL_TEST_DIR=1` 可保留部署回执与状态 JSON。

```bash
bash contracts/test/arc-drill-integration.sh
```

测试顺序为 `DRILL_DEPLOYMENT=true DISPUTE_WINDOW=60` 部署与记录、Safe 接受四项管理员移交、执行 `arc-drill.sh 1` 开市、推进到共同开盘时刻再执行 `1`、常规截止后执行 `2`、等 60 秒执行 `3`，最后推进到独立的超时截止后满七天再执行 `3`。

批量终裁测试另外准备两道待终裁题目，比较后台导出与 Cast 独立编码的 calldata 和 Safe 交易哈希。通过 `safe-exec.sh --operation delegatecall` 实际发送导出交易，并核对两道题已终裁及 Safe nonce 只增加一次。

本地以独立的 2/3 测试合约复用 Safe v1.4.1 的签名哈希和 ECDSA 排序校验。`--dry-run` 的两段签名分别通过 `cast wallet verify --no-hash`，且不消耗 nonce。测试合约覆盖 `ExecutionFailure` 事件分支，本地也验证了成功的管理员移交与终裁。官方 Safe v1.4.1 的链上执行由主持人在 Arc 验证。官方 Safe 在本工具的零退款配置下遇到目标回退时，外层交易也可能直接回退。

一次本地运行的两个市场各买卖一笔，常规领奖到账 **9.154658 Mock USDC**，超时领奖到账 **5.952337 Mock USDC**。测试在超时边界前一秒确认结算步骤尚未执行，并在边界到达后验证结算与领奖成功。测试还验证了卖出已上链但哈希未写入时按 nonce 恢复、Safe nonce 变化后重新签名，以及全部阶段重跑后状态文件逐字节一致。交易哈希输出到终端，完整记录见测试目录中的 `deployments/31337.drill-state.json`。

## 本地 Blockscout 源码验证测试

测试使用两套真实回执生成验证参数，并用本地模拟接口核对提交次数、请求字段与最终状态。在仓库根目录执行。

```bash
bash contracts/test/verify-blockscout-integration.sh
```

## 原 Foundry 脚本的本地 Anvil 演练

以下命令使用 Foundry、Cast、Anvil 和 `jq`。先启动本地独立链，再在 `contracts/` 打开另一个终端执行后续命令。若 31337 已有记录，先归档本地发布与演练的 JSON 和回执。

```sh
anvil --host 127.0.0.1 --port 18547 --hardfork cancun
```

用 Anvil 公开助记词派生本地账户。序号 0 部署、1 开题与判定、2 模拟 Safe 接受管理权及终裁、3 交易、4 收协议费、5 收集成费、6 签徽章。

```bash
export RPC_URL=http://127.0.0.1:18547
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
deployer="$(cast wallet address --private-key "$PRIVATE_KEY")"

forge build --force --sizes --offline
export COLLATERAL="$(forge create test/utils/MockCollateral.sol:MockCollateral --offline \
  --rpc-url "$RPC_URL" --broadcast --unlocked --from "$deployer" --json \
  --constructor-args 'Mock USDC' mUSDC 6 | jq -er '.deployedTo')"

DRILL_DEPLOYMENT=false DISPUTE_WINDOW=86400 forge script script/Deploy.s.sol:Deploy \
  --rpc-url "$RPC_URL" --offline --broadcast --slow
DRILL_DEPLOYMENT=false forge script script/Deploy.s.sol:Deploy --sig 'record()' --rpc-url "$RPC_URL" --offline
forge script script/Verify.s.sol:Verify --sig 'intermediate()' --rpc-url "$RPC_URL" --offline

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

DRILL_DEPLOYMENT=true DISPUTE_WINDOW=60 forge script script/Deploy.s.sol:Deploy \
  --rpc-url "$RPC_URL" --offline --broadcast --slow
DRILL_DEPLOYMENT=true forge script script/Deploy.s.sol:Deploy --sig 'record()' --rpc-url "$RPC_URL" --offline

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

- Drill 只读取 `deployments/<chainId>.drill.json`。阶段 1 在 `DRILL_START` 前开两个市场，开盘后再次运行阶段 1 完成交易。为两笔开市交易留出充分的上链时间，并从 `CreateNewMarket` 回执核对地址。如果开市实际晚于指定开盘时刻，工厂按实际时刻计算地址，可使用新的 `DRILL_ID` 与开盘时间重新演练。多笔交易广播中断时，检查回执并优先用 `forge script script/Drill.s.sol:Drill --sig 'run(uint8)' 1 --rpc-url "$RPC_URL" --broadcast --slow --resume` 恢复。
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

本地 31337 的发布和演练部署各有 **28 笔**成功交易。发布记录写于区块 **29**，窗口 **86,400 秒**。中间核对列出四项待接受的移交，此时严格核对以 `Controller: DEFAULT_ADMIN transfer not accepted` 失败。模拟 Safe 接受全部四项移交后，严格核对通过。向部署者授予自定义角色会使严格核对失败，撤销后核对恢复通过。

演练记录写于区块 **64**，窗口 **60 秒**。只有发布记录时，Drill 因缺少演练记录失败。发布 JSON 与演练前的副本逐字节一致。三阶段广播完成后，发布严格核对再次通过。常规领奖到账 **9.154658 USDC**，超时领奖到账 **5.953216 USDC**，下表回执状态均为成功。

| 交易 | 区块 | 哈希 |
| --- | ---: | --- |
| 常规开市 | 68 | `0x6446711aa415629696370472cd1b5d7c940bfbf2a3405fd7b0b693e5d8354a4c` |
| 超时开市 | 69 | `0x70f32258bde28dca92a8afdd0950b1a720a973998e5bc8e477945ae524ce360e` |
| 常规买入 | 73 | `0x1dda4f125f91fc2dc4de9107acf55be902bcfd1365686a007c3a0e9c6d662c0a` |
| 常规卖出 | 75 | `0x23ae5088813ae9b83b74c78d4316d69028313095ad1bcc54a22373f2d6653dbd` |
| 超时市场买入 | 77 | `0x47ce8b1b5ca7631dc281845efec645667d7cfdd46c37399a93ff443d3d78e320` |
| 判定 | 80 | `0xf530e5e3a545897df82158d87c6a630a00969d298d36bb8e79683d76002e0ee3` |
| 终裁 | 82 | `0xe73851118318d800eeda15999fdb0eeec2422a12a0987efb5e8c9e0d7becc571` |
| 常规领奖 | 83 | `0xaca718b3573c4f2368e857593a33f48eb2f0b67e075b97788020ab90aaeaa89d` |
| 超时结算 | 85 | `0x48ea548bce8ddb46bec2fee3d5f084dffd67307ae38387780552879a25784df6` |
| 超时领奖 | 86 | `0xaeb41440949a30b164284faea5bfe97469d879bc0ef6069350bd04b763e54677` |

## 导出 ABI

```sh
script/export-abi.sh
```

生成的 ABI 在 [abi/](abi/)，事件语义、索引字段和发布地址口径见 [EVENTS.md](EVENTS.md)。

## 应急手册：判定热钱包失陷

判定热钱包（持有 RESOLVER_ROLE）一旦被盗或行为异常，须在 **24 小时内**完成以下步骤（争议窗口与撤销后的超时等待期均为 24 小时）：

1. **撤换判定密钥**：由 Adaptor 的 DEFAULT_ADMIN（Safe 多签）对失陷地址执行 `revokeRole(RESOLVER_ROLE, 失陷地址)`，并向新热钱包授予 `RESOLVER_ROLE`。
2. **纠正答案**：对被篡改的题目，由 FINALISER_ROLE（Safe 多签）调用 `emergencyResolve(questionId, 正确答案, 依据链接)`。应急改判不计入改判次数，并重新开始 24 小时争议窗口；对已被撤销、处于未判定状态的题目，应急判定同样可阻止超时结算。
3. **按正常流程终裁**：应急改判满 24 小时后，由 FINALISER 调用 `finalise`。
4. **必要时暂停交易**：GUARDIAN 可暂停买卖与领奖（判定、终裁不受暂停影响），待处置完成后由 UNPAUSER 恢复。
5. **最后手段**：若 Adaptor 本身存在缺陷导致题目无法处理，由 ProxyAdmin owner（Safe 多签）升级 Controller 实现进行救援（见升级救援演练测试）。

监控建议：链下服务订阅 `Resolved`、`EmergencyResolved`、Controller 的 `Unresolve`、`RoleGranted`/`RoleRevoked` 事件，对同一题目的异常改判与撤销立即告警。
