---
name: kismet-feature-roadmap
description: 2026-12-08 用户确认的 Kismet 对标 42.space 补功能路线（改版→A 积分社交→B 批量上新→C Blitz→D AI 代理与 NFT）与界面方向
metadata:
  node_type: memory
  type: project
  originSessionId: 39d650b9-4bd0-47f2-aaa7-c97992f7f8d4
  modified: 2026-12-08T03:41:41.945Z
---

2026-12-08 用户看了本地预览后认为界面与功能都和 42.space 差距太大，确认：

- **界面方向**：布局、信息架构、交易终端质感尽量贴近 42，**主色蓝色**；不得复制 42 的 Logo、插画、品牌文案与紫粉配色。改版范围：市场卡片与详情页、首页、新手教程（OpenSpec 变更 `redesign-web-ui`）。数据口径改为结果市值、潜在回报倍数（奖池 ÷ 结果市值）、24h 涨跌、总市值。
- **补功能顺序**（用户："就按照你的推荐来做"）：
  - A 积分榜与社交：总榜/周榜、聚光卡、分享卡片、怎么赚积分、交易盈亏、市场图片（不改合约）
  - B 批量上新市场工具：题库模板、批量建题、市场图片上传（不改合约）
  - C Blitz 类快速轮次：先调研 Arc 测试网价格预言机，再走 OpenSpec 提案 + Claude/Codex 三方评审 + 新合约（推翻了早期"快速轮次移出第一版、W7 后评估"的决定）
  - D AI 代理交易与 NFT 通行证：C 之后；付费 NFT 经济设计须再与用户确认

**Why:** 用户要做长期主流产品，参照 42 的完整度；早期 MVP 收窄是因零资金约束。
**How to apply:** 每批仍走 Codex 开发 + 主持人审查 + 本地真实网络验证；涉及合约的 C/D 必须先提案与三方评审。相关：[[arc-long-term-direction]]、[[local-first-before-deploy]]
