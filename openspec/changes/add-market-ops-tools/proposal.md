## Why

运营需要一次准备多道双语题目，提前发现标题冲突和种子预算风险，并沿用现有调度开市。XP 首周展示和市场分享卡片也需要明确区分预估与展示结果。

## What Changes

- 提供五种双语模板、实时预览、CSV/JSON 导入和下载示例。
- 增加逐行预检、预算及按开盘分批、原子写入、题库筛选分页和批量审计操作。
- 支持可配置的公开 Blob 图片上传及分类默认图标。
- XP 总榜纳入本周估算，分享卡片标明主要结果。

## Capabilities

### Modified Capabilities

- `market-operations` 提供批量题库预检、事务写入与审计。
- `admin-console` 提供模板、导入、运营列表与图片上传。
- `xp-leaderboard` 更新总榜积分口径和统计。
- `social-sharing` 标明市场卡片指标对应结果。

## Impact

影响 Web 后台与公共展示，以及共享 API 类型。沿用现有数据库结构与链上调度。
