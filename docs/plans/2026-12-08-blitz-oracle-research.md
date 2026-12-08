# Blitz 快速轮次：Arc 测试网价格预言机调研（2026-12-08）

用于路线图 C（30 秒一轮、多资产涨幅比较的快速玩法）的前置调研。结论：**Arc 测试网上没有"免费、开箱即用、自动推送"的高频价格源**，可行方案均需要额外接入或自建链下服务。

## Arc 官方列出的预言机

Arc 文档（https://docs.arc.io/arc/tools/oracles）列出 Chainlink、Chronicle、Pyth、RedStone、Stork 五家。

## 链上核实（Arc 测试网，chainId 5042002）

| 提供商 | 地址 | 链上结果 | 结论 |
|---|---|---|---|
| Pyth Core（免费拉取模式） | Pyth 文档测试网栏为"—" | 候选地址 `0x8250…1487a`、`0x8739…58F1` 等均无代码 | **未部署** |
| Pyth Pro（原 Lazer，低延迟） | `0xACeA761c27A909d4D3895128EBe6370FDE2dF481` | 有代码，`version()` = `0.3.0` | 已部署；需 Pyth Pro 访问令牌（付费/申请制） |
| Stork（拉取模式） | `0xacC0a0cF13571d30B4b8637996F5D6D774d4fd62` | 有代码，`version()` = `1.0.6`；读取 `BTCUSD`/`ETHUSD` 回滚 `StaleValue()` | 已部署但链上无新鲜价格，需用 Stork API Key 取签名数据并自行提交上链 |
| Chainlink | Data Feeds / Data Streams | 公开地址目录未找到 Arc 测试网条目（待进一步核实） | Data Streams 需申请访问 |
| Chronicle / RedStone | 推送 / 拉取 | 未核实 | 待调研 |

注：第三方文章称"Pyth 价格源已在 Arc 测试网上线"，指的应是 Pyth Pro，而非免费的 Pyth Core。

## 可选方案

1. **Stork 拉取模式**：申请 Stork API Key；轮次开始与结束时由我方链下服务取签名价格并调用合约更新、在同一交易中读取。去中心化程度较高，依赖 API Key 获取。
2. **Pyth Pro**：申请访问令牌；延迟最低；可能产生费用。
3. **自建价格判定**：链下服务从多个公开行情源（如交易所公共行情接口）取中位数，作为轮次结果由判定角色提交，附证据（与现有 KismetAdaptor 管理员判定 + 争议窗口模式一致）。无外部依赖、零成本，但信任集中，30 秒轮次难以设置有意义的争议窗口。
4. **混合**：测试网先用方案 3 验证玩法与体验，主网前切换到 Stork 或 Pyth Pro。

## 待定事项（C 阶段提案时与用户确认）

- 是否申请 Stork API Key 或 Pyth Pro 访问令牌（由用户注册）；
- 快速轮次的争议/结算机制（价格源即判定依据时，是否仍需争议窗口）；
- 轮次合约是否复用现有市场合约（每轮一个市场的成本与 gas）或新建专用合约；
- 链下保活服务：Vercel Hobby 调度最短 15 分钟，无法驱动 30 秒轮次，需要常驻进程（如 Vercel Daemons 或其他主机）。

参考：
- https://docs.arc.io/arc/tools/oracles
- https://docs.pyth.network/price-feeds/core/contract-addresses/evm
- https://docs.stork.network/resources/contract-addresses/evm
