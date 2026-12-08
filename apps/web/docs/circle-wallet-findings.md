# Circle PIN 钱包实测记录

首期用 PIN 和安全问题初始化 Circle EOA 钱包，链为 ARC-TESTNET。Circle 设备会话通过 Cookie 维持，跨设备用恢复码。恢复码只显示一次，并且只用于恢复应用会话。调用合约和签名仍需在 Circle SDK 确认。邮箱 OTP 和 Google 登录留待下一阶段，后台配置见 [Circle 配置手册](./circle-setup.md)。

## 本机运行

先对本地数据库应用 `0003_circle_accounts.sql`，再用已配置 Circle 测试凭据的进程启动应用。浏览器使用 HTTPS。探针从进程环境读取 `CIRCLE_API_KEY`、`NEXT_PUBLIC_CIRCLE_APP_ID` 和 Arc RPC 配置。默认访问 `https://localhost:3001`，可用 `E2E_BASE_URL` 指定本地站点。

```bash
pnpm --filter kismet-sdk build
pnpm --filter web exec node scripts/circle-probe.mts
```

探针以有界面的 Chromium 打开英文站点。保存恢复码后设置测试 PIN 和安全问题，再按浏览器提示注资并确认一笔操作。关闭浏览器后读取终端 JSON。两种估费测试只创建 USDC 授权挑战。可用 `CIRCLE_PROBE_TRANSACTION_ID` 查询该钱包的一笔已知交易，或留空观察页面的实时轮询。报告仅包含结论与字段名。

Playwright 手动规格在恢复码保存步骤和必要的 iframe 步骤等待操作。可将六位测试 PIN 注入 `E2E_CIRCLE_PIN`，当 iframe 露出匹配的原生控件时规格尝试填写。截图在钱包初始化后保存到该测试的输出目录。

```bash
PWDEBUG=1 E2E_CIRCLE_MANUAL=1 pnpm --filter web exec playwright test --config playwright.config.ts circle.manual.spec.ts --headed
```

## 主持人填写

| 验证项 | 通过条件 | 实测结果 |
|---|---|---|
| 配置实体 | `GET /v1/w3s/config/entity` 的 App ID 与应用一致 | 待填写 |
| 创建用户与会话 | 新建账户、SDK 短期凭据、Secure/HttpOnly/SameSite=Lax 设备 Cookie，刷新仍是同一钱包 | 待填写 |
| PIN 初始化 | 返回挑战，设置 PIN 和安全问题后仅绑定一个 EOA / ARC-TESTNET 钱包，核对钱包列表字段及 `155106` | 待填写 |
| 跨设备恢复 | 恢复码仅展示一次，新浏览器恢复原地址，服务端拒绝错误恢复码，退出其中一台设备后另一台仍有效 | 待填写 |
| 水龙头与余额 | Circle 水龙头选择 Arc Testnet 和 USDC，应用余额自动刷新 | 待填写 |
| USDC 授权与首笔买入 | 两次独立、主动 PIN 确认，记录注资耗时、含注资总耗时以及到账至首笔成功耗时（目标 ≤ 60 秒） | 待填写 |
| 显式 EIP-1559 | `gasLimit` 向上取整 1.2 倍，`priorityFee` 为 1 gwei，`maxFee` 为 2 倍基础费用与 40 gwei 中较大值。验证字段单位和交易上链 | 待填写 |
| `feeLevel=MEDIUM` | Circle 接受授权挑战，实际执行费用满足 Arc 最低价（规范基线 20 gwei）及小费要求，记录上链状态 | 待填写 |
| 异步状态与入库 | 确认交易 ID 是否出现在 SDK 回调。确认 `/transactions?refId=…` 查询与交易详情的 `walletId`、`state`、`txHash`、`errorReason`，以及回执入库后的数据刷新 | 待填写 |
| 取消与挑战过期 | 关闭 iframe 可按原业务键继续。过期挑战状态可由 Circle 查询确认，续发保留原业务引用，链上最多一笔 | 待填写 |
| 卖出与 ERC-6909 授权 | 只授权当前结果和所需数量，再执行卖出，核对最低净回款 | 待填写 |
| 领奖与徽章 | 验证正常及超时市场逐结果授权和领奖，徽章按当前签名凭据领取 | 待填写 |
| EIP-191 签名 | 条款、生成及绑定邀请码均由 Circle 签名，服务端以当前 EOA 验证，任意消息被拒绝 | 待填写 |
| 凭据过期 | 短期 userToken 过期后自动刷新，应用会话失效时重新登录或恢复 | 待填写 |
| 双语及 Preview | 中文和英文的 PIN、安全问题、挑战及恢复提示可用，Preview 在受支持的域名通过完整流程 | 待填写 |
| WalletConnect 真机 | 移动端连接外部钱包，切换到 eip155:5042002 并完成确认 | 待填写 |
| 邮箱与社交登录 | 后续阶段验证 deviceId → deviceToken、SMTP 与 Preview 域名回调 | 后续启用 |
