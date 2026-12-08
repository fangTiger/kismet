## Why

市场浏览和交易界面需要更集中地呈现市值、成交与结算信息，并引导初次访问者理解奖池和判定机制。

## What Changes

- 更新首页、市场卡片、详情交易终端及桌面导航，采用 Kismet 蓝色主题，覆盖 390px 布局。
- 读 API 增补市值、回报倍数、涨跌、累计成交额、持有人、相关市场和标题搜索。
- 提供可重开的三步双语教程，保留既有钱包、报价与签名流程。

## Capabilities

### New Capabilities

- `onboarding-tutorial`：版本化的新手教程与可控动画。

### Modified Capabilities

- `market-browsing`：扩展尚在进行的 `add-web-app` 市场浏览规范，更新数据和布局。

## Impact

涉及 `packages/kismet-api` 和 `apps/web` 的查询、页面及测试。沿用现有依赖和合约接口。
