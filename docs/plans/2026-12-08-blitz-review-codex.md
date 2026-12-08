## 结论

**有条件同意。** 彩池制和确定性轮次适合 Arc 测试网，可以省掉每轮开市交易和种子 USDC。当前简报须先补齐取价规则、退款状态机和资金安全约束，再进入 OpenSpec。首版建议采用 **60 秒 UTC 对齐轮次、前 30 秒下注、后 30 秒锁定、零协议费**。下注、结算和退款交易仍需用户或提交者支付 USDC gas。[设计简报](/Users/captain/python/claude/captain-arc/docs/plans/2026-12-08-blitz-design-brief.md:11) · [现有开市注资路径](/Users/captain/python/claude/captain-arc/contracts/src/ft/controllerv2/FTControllerV2.sol:83)

## 阻断

1. **指定秒的多源历史 K 线假设不成立。** Coinbase Exchange 最细 1 分钟，每次最多 300 根，公开接口每 IP 10 次/秒、突发 15 次。Kraken 最细 1 分钟，仅保留最近约 12 小时的已收盘分钟线，另有未收盘项，官方建议每 IP／交易对每秒至多一次。Binance Spot 支持 `1s` 和 `1m`，每次最多 1000 根，权重 2，按 IP 限流。首版可固定使用 Coinbase、Kraken 的 USD 交易对，取边界 `t` 前一根已收盘 `[t−60,t)` 的收盘价，双源一致性达标才签。缺线、过期或偏差超限按预定规则作废。若纳入 Binance 的 USDT 对，须先定义汇率归一。Kraken 数据须及时归档，24 小时后首次请求可能已取不到。若坚持 30 秒轮，改用可回取的带签秒级报告，或持久采集逐笔成交并验证补漏能力。[Coinbase K 线](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles) · [Coinbase 限流](https://docs.cdp.coinbase.com/exchange/rest-api/rate-limits) · [Kraken K 线](https://docs.kraken.com/api-reference/market-data/get-ohlc-data) · [Kraken 限流](https://support.kraken.com/ca/articles/206548367-what-are-the-api-rate-limits-) · [Binance 现货接口](https://developers.binance.com/en/docs/catalog/core-trading-spot-trading/api/rest-api/market) · [Binance 限流](https://developers.binance.com/en/docs/products/spot/rest-api)

2. **签名者能改价，也能选择性拒签。** 多源中位数由服务端计算，链上签名只能证明谁签了。建议用 EIP-712 一次签整轮六价，域绑定 `chainId`、Blitz 合约和版本，消息绑定 `roundId`、起止秒、固定资产顺序、配置版本和证据哈希。合约校验精度、正值及价格上界。公开发布唯一签名包，持久保存原始响应、取样和拒签记录，允许第三方复算和提交。结算窗口固定为 `[end+delay, deadline)`，到 `deadline` 后任何人可触发不可逆全额退款，用户可在同一笔交易中触发并领取；退款路径须独立于签名者、验证器和暂停。单签限低额测试网，真实资金前须引入独立签名者门限或可独立验证的第三方报告。

3. **存量轮的规则和负债必须锁定。** 按轮次生效预先固定费率、金库、验证器、签名者及取价口径。Safe 2/3 经链上时间锁只改未来轮；密钥泄露时预授权的紧急路径只能停收新注，让受影响的未决轮按明确规则退款，不能改判。建议 Blitz 资金合约无代理升级，新版本另行部署。固定使用 6 位 ERC-20 USDC，以 `SafeERC20`、先记账后转账和重入保护处理资金。结算、单户领奖及退款均为常数开销，禁止遍历参与者。协议费单独提取，防止金库收款失败卡死用户资产。禁止提走未领取负债。现有市场把领取纳入暂停，Blitz 应保留用户退出路径。[现有领取逻辑](/Users/captain/python/claude/captain-arc/contracts/src/ft/FTMarketV2.sol:223) · [治理与 USDC 规范](/Users/captain/python/claude/captain-arc/openspec/changes/add-market-contracts/specs/protocol-governance/spec.md:36)

## 重要

- **彩池数学。** 总池 `T`，所有并列赢家实押合计 `W`。空轮跳过，`W=0` 或无效轮退本金且免手续费。有效轮按整轮向下取整一次费用 `F`，再按用户合并后的中奖本金 `s` 支付 `floor((T−F)×s/W)`。明确 `W=T` 是否免手续费，首版建议免收。余尘须按固定规则处理，领取顺序不得影响到账或本金债权。涨幅用有界交叉乘积比较 `期末价/期初价`，全跌取跌幅最小者，精确相等才并列。公开池和已知开盘价给尾盘用户信息优势，15 秒锁定只能缓解。建议更早封盘、限制单轮敞口，并标明预估回报会被后续下注稀释。
- **时间与实时性。** `genesis` 取 UTC 整分钟，显式拒绝此前下注。合约以出块时间执行半开窗口，下注交易携带预期 `roundId`，防止迟到后落入下一轮。前端用链头时钟校准倒计时，从 RPC 和交易回执读轮次、奖池及领取状态，行情可用公共 WebSocket 或共享缓存，并标注延迟。价格 API 按轮次限流、并发去重，读持久证据。仓库使用的是 Hobby **Schedules**，支持 15 分钟且有 15 分钟抖动，足以批量补录分钟线和历史索引。原生 Cron Jobs 有独立的每日限制。发布下注、结算、作废、领取、退款及治理变更事件，记录轮次、金额、赢家位图、配置版本和证据哈希。[项目调度说明](/Users/captain/python/claude/captain-arc/apps/web/README.md:114) · [Schedules 限额](https://vercel.com/docs/schedules/limits) · [Cron Jobs 限额](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)
- **第三方预言机。** Stork 与 Pyth Pro 均有 Arc 测试网官方地址。Stork 鉴权接口仅可回取最近 10 分钟的签名值，常规链上更新只接受更新的值，应验证历史原始签名并提前归档。Pyth Pro 支持鉴权回取指定时间的 EVM 签名包，优先做延迟结算验证。Arc 官方已宣布 Chainlink Data Feeds 和 Data Streams 上测试网。Feeds 的更新口径难以保证秒级边界，Streams 需鉴权取报告并链上验签，还须验证报告有效期。本次核实到官方支持和接入方式，三资产覆盖、授权成本及延迟提交的端到端可用性仍待实测。[Stork 地址](https://docs.stork.network/resources/contract-addresses/evm) · [Stork 接口](https://docs.stork.network/api-reference/rest-api) · [Pyth 地址](https://docs.pyth.network/pro/contract-addresses) · [Pyth 历史签名](https://docs.pyth.network/api-reference/on-chain-updates/signed-price) · [Arc 公告](https://www.arc.io/blog/how-chainlink-unlocks-new-design-capabilities-on-arc) · [Chainlink 验签](https://docs.chain.link/data-streams/tutorials/evm-onchain-report-verification)

## 建议

- 42 官方页面确认三选一玩法。由 42 驱动的 Binance Wallet 版公开规则为 30 秒一轮、前 15 秒可买、末点相对涨幅判胜，服务费仅在买入收取。42 自营 Blitz 的确切费率及取价细则未从一手资料确认，Kismet 的 2% 应作为独立决策。[42 Blitz](https://www.42.space/blitz) · [合作版规则](https://www.binance.com/en/support/faq/detail/1ba6e3a2e9f442a6933e518d4f37fe0e)
- 首版暂缓按毛下注额计 XP，避免用单边池、对押和退款轮低成本刷量。进入 OpenSpec 时，把守恒、领取顺序、截止秒、数据缺失、重复结算、签名重放、暂停退出和验证器切换列为验收场景。[现有 XP 计量入口](/Users/captain/python/claude/captain-arc/apps/web/src/server/points/engine.ts:125)