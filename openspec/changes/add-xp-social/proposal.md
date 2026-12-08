## Why

测试者需要一个入口查看测试网 XP 的规则、结算和排名，并能分享 XP 与市场快照。市场活动和持仓也需要展示可核对的盈亏。

## What Changes

- 新增双语 XP 页，将旧排行榜重定向至新区块。
- 为 XP 与市场提供分享预览、标准 Open Graph 元数据及 1200×630 PNG。
- 读 API 提供排名统计、地址查询、版本规则及交易与持仓盈亏。
- 题库接收白名单内的市场图片，修正终裁后市值曲线末端和首页网格背景。

## Capabilities

### New Capabilities

- `xp-leaderboard`：总榜、周榜、规则及结算信息。
- `social-sharing`：双语分享页面、市场元数据和 PNG。

### Modified Capabilities

- `market-browsing`：展示活动、持仓盈亏及白名单市场图片，统一终裁后的市值。

## Impact

涉及 Web、读 API 契约、题库和索引查询。使用现有 Next.js 图像渲染能力。
