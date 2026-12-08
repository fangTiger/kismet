## Why

合约与链下服务就绪后，普通用户仍需要一个能"一听就懂、点开就能用"的界面：浏览信息市场、用 Circle PIN 钱包或外部钱包登录、按次买卖结果代币、查看持仓与领奖、领取测试网 XP 与早期测试者徽章；运营也需要可视化后台完成录题、判定与终裁准备。测试网验收指标（≥200 钱包、≥150 独立用户、新用户 60 秒内完成首笔交易、次周回访 ≥25%）都依赖这个前端。

## What Changes

- 在 `apps/web` 中实现前端（Next.js 16 App Router，复用 `packages/kismet-sdk` 与 add-offchain-services 的读 API）：
  - 市场列表与详情（分类、热度、即将截止；各结果价格、价格曲线、奖池、规则、判定依据、争议窗口倒计时、终裁状态）。
  - 交易：按金额买入 / 按数量卖出，链上实时报价、滑点设置、限额提示、按需额度授权（不做无限授权）、交易状态与失败重试。
  - 登录：不登录可浏览全部内容，点击交易时登录；**Circle 用户控制钱包（PIN，EOA）为主入口**，外部钱包（RainbowKit/wagmi，含 WalletConnect）为备选；Preview 开放前完成 Circle 在 Arc 测试网的最小可行验证；确认界面保持开启；新用户注资引导（Circle 测试水龙头）。
  - 我的：持仓与估值、可领奖与一键领奖、成交历史、测试网 XP（按周）、邀请码、徽章领取。
  - 排行榜：按周与总计 XP。
  - 运营后台 `/admin`：白名单钱包登录；题库管理、开市状态、判定提交（含依据链接与二次确认）、Safe 终裁交易数据导出、告警与偿付面板。
- 合规与体验：中英双语；受限地区访问拦截（`proxy.ts` 按请求国家）；首页与交易页风险提示与用户条款；统一"信息市场"文案；数据新鲜度提示；移动端优先的响应式布局。
- 端到端测试：Playwright 在本地 anvil + 本地链下服务上覆盖浏览、外部钱包交易、领奖与后台判定流程。

## Capabilities

### New Capabilities
- `market-browsing`: 市场列表、筛选排序、市场详情与价格曲线、数据新鲜度提示。
- `trading-ui`: 报价、滑点、限额提示、授权、买入卖出、交易状态与错误处理。
- `wallet-access`: 延迟登录、Circle 用户控制钱包、外部钱包、网络切换、签名体验实测。
- `portfolio-and-rewards`: 持仓、领奖、成交历史、XP、邀请码、徽章领取、排行榜。
- `admin-console`: 运营后台的鉴权、题库、判定、终裁交易导出、告警面板。
- `compliance-and-i18n`: 地区拦截、风险提示与条款、"信息市场"文案、中英双语。

### Modified Capabilities
（无）

## Impact

- 代码：`apps/web` 前端页面、组件、钱包集成、i18n、`proxy.ts`、Playwright 测试。
- 外部依赖：Circle Developer Console（User-Controlled Wallets 的 App ID 与 API Key，后续启用社交登录时配置 OAuth）、WalletConnect（Reown）projectId——**均需用户注册提供**。
- 依赖 add-offchain-services 的读 API、后台 API、徽章签名 API 与 kismet-sdk；依赖 add-market-contracts 的合约与 ABI。
