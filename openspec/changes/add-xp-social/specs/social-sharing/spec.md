## ADDED Requirements

### Requirement: XP 与市场分享
XP 和市场 SHALL 提供中英文 1200×630 PNG、预览、复制链接、下载以及带预填文案和链接的 X 分享。共享页面 MUST 提供指向对应 PNG 的 OG 与 X 元数据。XP 卡片展示 Kismet、脱敏地址、XP、排名、周增量和测试网价值说明，市场卡片展示标题、首要结果的市值、回报倍数与剩余时间。

#### Scenario: 访问分享链接
- **WHEN** 用户或社交抓取器打开当前语言的 XP 或市场链接
- **THEN** 页面声明该语言的 PNG 地址，图片请求返回 image/png
