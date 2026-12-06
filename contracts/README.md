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
