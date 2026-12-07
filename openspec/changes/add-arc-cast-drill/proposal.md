## Why

Arc USDC 的转账依赖原生预编译，Foundry 本地脚本模拟无法执行该路径。已部署的 2/3 Safe 还需要可复用的交易工具，以接受管理员移交并完成演练终裁。

## What Changes

- 添加 Safe v1.4.1 的双签执行工具，支持仅生成签名和校验执行回执。
- 添加基于 Cast 的三阶段演练脚本，按回执保存市场地址和交易哈希，支持续跑。
- 在本地 Anvil 验证三阶段演练，并记录 Arc 实测数据和主持人操作命令。
- 为 Cast 的瞬时 RPC 错误增加有限次指数退避，并用交易回执和发送账户 nonce 恢复广播。

## Capabilities

### New Capabilities

- `arc-cast-drill` — Safe 双签管理以及 Arc 市场演练操作。

### Modified Capabilities

## Impact

影响 `contracts/script/`、本地测试与合约 README。运行依赖 Bash、Cast 和 jq。
