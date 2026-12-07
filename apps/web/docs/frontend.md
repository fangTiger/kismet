# Kismet 前端开发与验证

## 路由与数据流

`apps/web` 使用 Next.js App Router。页面统一带 `/zh` 或 `/en` 前缀，由 `next-intl` 处理语言路由、Cookie 和消息。业务文案放在 `messages/zh.json` 和 `messages/en.json`，题库的双语标题及结果与市场投影绑定。主题通过 `kismet-theme` Cookie 在服务端应用，支持跟随系统、亮色和暗色。

| 路由 | 数据与交互 |
| --- | --- |
| `/[locale]`、`/[locale]/markets/[market]` | 服务端从 Drizzle 读模型渲染列表和详情。客户端通过 TanStack Query 刷新成交和价格历史，经 `/api/rpc` 读取链上价格、OT 供应、余额和授权。详情在输出加载骨架前检查市场是否存在，未知地址返回 HTTP 404。 |
| `/[locale]/portfolio`、`/[locale]/leaderboard` | 我的页连接钱包后展示实时持仓、领奖、成交历史、周 XP、邀请和徽章。排行榜读取索引及 XP 结算结果。 |
| `/[locale]/admin` 及子路由 | 白名单 EOA 使用 ERC-4361 登录。题库由 `/api/cron/tick` 调度开市，判定先预览、再确认提交。终裁页导出带 nonce 和哈希的 Safe MultiSend 数据，告警和偿付由受会话保护的接口读取。 |
| `/[locale]/terms`、`/risk`、`/region-restricted` | 用户条款、风险提示和受限地区说明。 |

`kismet-api` 提供 Zod API 契约与共享类型，`kismet-sdk` 提供 ABI、部署配置及报价工具。客户端交易 Hook 位于 `src/components/market` 与 `src/components/portfolio`，保持 `'use client'`。`src/lib/trade` 的 `TradeExecutor` 统一授权、买卖、领奖和徽章领取。外部钱包执行器先确认条款、预检交易，由用户确认签名或交易。拿到哈希后继续查回执，确认后调用 `POST /api/index/receipt`。索引完成后，读查询可以 `minBlock` 等待该区块。

`proxy.ts` 先处理语言路由，再按国家代码改写到同语言的限制页。用户写接口在服务端重复检查地区。`RESTRICT_READS=false` 时，受限访问者仍可打开条款、风险提示和排行榜，读 API 可继续访问。首次交易须签名接受当前条款。版本与哈希来自 `content/terms/v1.zh.md` 和 `v1.en.md` 的规范化正文，双方正文共同参与哈希。发布新条款时同步升级版本，并用新版本和哈希校验签名。

## 环境配置

| 变量 | 用途 |
| --- | --- |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | 构建时公开的 Reown 项目 ID。留空时启用浏览器注入钱包。 |
| `RESTRICTED_COUNTRIES` | 逗号分隔的两位国家代码，默认 `US`，空值放开地区限制。 |
| `RESTRICT_READS` | 默认拦截受限地区的页面。`false` 放行条款、风险提示和排行榜。 |
| `TRUST_PROXY` | 本地可信反向代理清洗地理请求头后可设 `true`。在 Vercel 上由平台提供可信地理头。 |
| `DATABASE_URL`、`DATABASE_DRIVER` | 数据库连接串保存在服务端。回环地址使用 `pg`，也可显式设 `DATABASE_DRIVER=pg`。常规 Neon 地址使用 Neon serverless 驱动。 |
| `KISMET_DEPLOYMENT`、`KISMET_LOCAL_DEPLOYMENT` | 部署选择默认 `release`，演练用 `drill`。本地端到端夹具选择 `local` 并注入 Foundry 部署记录，且只可用于非 Vercel、回环 RPC 环境。 |
| `ARC_RPC_URL`、`ARC_RPC_FALLBACK_URL` | 服务器 RPC 主备。也可分别配置 `ARC_TESTNET_RPC_URL` 和 `ARC_TESTNET_FALLBACK_RPC_URL`。浏览器端读链走同源代理。 |
| `ADMIN_SIWE_URI`、`ADMIN_ALLOWED_ADDRESSES` | 后台实际访问的 HTTPS URI 和逗号分隔的运营 EOA 白名单。会话使用 `Secure`、`HttpOnly`、`SameSite=Strict` 的 `__Host-` Cookie。 |
| `TERMS_VERSION`、`TERMS_CONTENT_HASH` | 默认从正文计算。覆盖时成对配置，门户仅在配置与发布正文一致时启用签署。 |
| `CRON_SECRET`、`HOT_WALLET_PRIVATE_KEY`、`BADGE_SIGNER_PRIVATE_KEY`、`FINALISER_SAFE_ADDRESS` | 调度鉴权、运营交易、徽章签发与 Safe 终裁导出。密钥只由服务端或独立操作者使用。 |

完整的服务端变量、分支隔离和运维命令见 [链下服务 README](../README.md)。

### WalletConnect 与 Circle

在 Reown 控制台创建项目，将发布及演练域名配置到该项目的允许来源，然后在对应构建环境设置 `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` 并重新构建。wagmi 和 RainbowKit 使用 Arc 测试网链 ID `5042002`，连接后的钱包负责交易签名。移动端 WalletConnect 对自定义链 `eip155:5042002` 的真机验证对应第 0 组任务。

Circle 第 0、4 组等待用户提供 Circle Developer Console 的 App ID 和 API Key。邮箱 OTP 需要 SMTP 配置，社交登录需要 OAuth client ID。第 0 组先验证 ARC-TESTNET EOA、验证方式、挑战与签名、费用和注资。按实测结论进入第 4 组接入服务端路由、客户端挑战、延迟登录和统一执行器。API Key 放在服务端。当前前端通过外部钱包完成交易。

## 本地运行

从仓库根目录运行。先在当前进程提供数据库连接串及所选部署需要的服务端配置。使用本地 Postgres 时，迁移命令与 Neon 相同。

```bash
DATABASE_URL='postgresql://localhost:5432/kismet' pnpm --filter web exec drizzle-kit migrate
DATABASE_URL='postgresql://localhost:5432/kismet' pnpm --filter web dev
```

后台本地联调应使用 HTTPS。完整离线测试由 Playwright 生成临时自签证书并提供回环 HTTPS 反代，后端使用 `next build` 和 `next start`。Playwright 在测试上下文接受该证书，应用沿用正常的 HTTPS SIWE 校验。

```bash
pnpm --filter web test:e2e
pnpm --filter web test:e2e full-flow.spec.ts
pnpm --filter web test:e2e pages.spec.ts
```

测试需要 Node.js 22+、已安装的 workspace 依赖、Playwright Chromium、Foundry 的 `anvil`／`forge`／`cast`、缓存的 solc 0.8.30、合约子模块、Postgres 的 `initdb`／`postgres`／`pg_isready`，以及 `openssl`、`jq`、`bash`。Homebrew 安装的 Postgres 若未加入 PATH，先将其 `bin` 目录加入 PATH。Chromium 需在可联网的安装阶段安装，运行测试时只需本机回环端口。

夹具以固定 Anvil 测试助记词启动链 ID `5042002`，通过 `Deploy.s.sol` 部署合约，布置 MockCollateral、2/3 Safe 及 MultiSend 测试夹具。全局准备创建临时数据库、应用 Drizzle 迁移、隔离构建目录，并预排一个供匿名浏览与交易的市场。主用例签署条款、模拟一次钱包 `-32601` 并手动重试、完成买卖、登录后台、新建题目与调度、判定和双签终裁，最后从我的页领取奖款与徽章。它对比链上余额、读接口与页面数值。Safe 用例执行后台导出的 calldata，核对 nonce、交易哈希和成功事件。Safe 测试合约复现 EIP-712 签名和批次调用行为。

截图测试覆盖 390×844 与 1280×844、中文与英文、亮色与暗色，共八种组合。每种保存首页、详情、我的、排行榜、后台、条款和地区限制页的 PNG，并断言 SSR 状态码、标题、语言和主题。未知市场断言 404。截图页面对浏览器控制台错误和未捕获异常均采用零容忍。采用截图制品与结构断言，倒计时等动态图像不作逐像素比对。另有移动端告警用例验证主体展开、横向滚动时确认按钮的位置以及确认写入。截图位于 `apps/web/test-results/`，成功和失败都会清理应用、数据库、Anvil、证书及两处临时工作目录。`E2E_VERBOSE=1` 可查看临时服务日志。默认 `pnpm test` 只运行常规测试。

## 已知问题

- Arc 公共 RPC 偶发 `-32601`、限流或连接中断。交易面板显示「网络暂时不稳定，请重试」。钱包没有返回哈希时，执行器仅以同一待处理 nonce 和相同交易内容重试，检测到 nonce 已变化时提示先核对钱包活动。钱包已返回哈希时，恢复入口继续查询该笔回执。
- 注入钱包和 WalletConnect 不使用 Base Account。钱包依赖仍会引用 Coinbase CDP SDK，项目用 `src/lib/stubs/cdp-sdk.ts` 占位，避免构建和 SSR 引入未启用的 SDK 实现。
- 钱包库必须参与 Next 构建。将其加入 `serverExternalPackages` 会让 SSR 从 `node_modules` 加载另一份 React，与 Next 的 React 实例发生冲突，曾导致 `Invalid hook call` 和页面 HTTP 500。构建命令保持 `next build`。
