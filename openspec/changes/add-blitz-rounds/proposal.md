## Why

Kismet 在 Arc 测试网上验证三资产短轮次竞猜。固定时间轴和彩池制让用户直接下注，无需逐轮开市或预注资。

## What Changes

- 部署独立、不可升级的 `KismetBlitz`，提供 60 秒流水线彩池、签名分钟价结算、用户拉取派彩与全额退款。
- 新增分钟线归档、唯一签名发布及结算兜底，索引 Blitz 历史并接入防刷 XP。
- 增加 `/blitz` 交易与领取界面，接入 Circle 意图白名单和回执校验。
- 测试网采用 v2 单签方案。主网前申请 Pyth Pro 或 Chainlink Data Streams，验证秒级报告和链上验签，再以独立新合约实现 42 式 30 秒实时定价。早期评审的 Stork 历史回取和门限签名作为预言机验证阶段的备选，主网产品路线以 v2 第 6 节的用户决定为准。

## Capabilities

### New Capabilities

- `blitz-rounds` 覆盖轮次、下注、派彩和退款。
- `blitz-price-attestation` 覆盖分钟行情归档、价格签名、作废和双签证据。
- `blitz-governance` 覆盖 Safe、Guardian、延迟生效的配置、暂停边界和费用提取。

### Modified Capabilities

本变更引入三个独立能力。

## Impact

- C1 交付 OpenSpec、独立合约、Foundry 测试和部署脚本。链下服务、索引、XP、前端、Arc 广播演练与审计按任务分期。
- Arc 测试网沿用 6 位 ERC-20 USDC、Safe 和现有部署清单。合约入口无许可，地区拦截由前端和 API 实施。
- 短周期涨幅竞猜具有类似二元期权的合规风险。主网上线前需单独评估司法辖区和零售限制、行情再分发条款及托管计划商用条件。
