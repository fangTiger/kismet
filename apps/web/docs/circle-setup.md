# Circle 用户控制钱包配置手册

本文记录 Kismet 接入 Circle 用户控制钱包（User-Controlled Wallets）所需的后台配置。当前阶段（2026-12-08）先使用 **PIN 流程**；Google 登录与邮箱验证码登录的配置步骤保留在下文，待启用时按步骤操作。

## 1. Circle Developer Console

- 网址：https://console.circle.com/
- **API Key**：Keys → Create a key → API key → **Standard Key**。测试网 Key 以 `TEST_API_KEY:` 开头，属于服务端机密，只能放在服务端环境变量 `CIRCLE_API_KEY`（本地 `apps/web/.env.local`，部署时配置为 Vercel 敏感变量），绝不能进入前端或仓库。
- **App ID**：Wallets → User Controlled → **Configurator** 页面复制，前端通过 `NEXT_PUBLIC_CIRCLE_APP_ID` 使用（非机密）。
- 区块链：Arc 测试网标识为 `ARC-TESTNET`。
- Web SDK：`@circle-fin/w3s-pw-web-sdk`。
- 主网前必须轮换 API Key（当前测试网 Key 曾在对话中出现过）。

## 2. 登录方式（Configurator → Authentication Methods）

### 2.1 PIN 流程（当前使用）

无需额外第三方配置。服务端用 API Key 创建用户并签发 userToken，用户在 Circle SDK 弹出的界面中设置 PIN 与安全问题，之后每笔合约调用都在 Circle 确认界面输入 PIN 确认。

### 2.2 Google 登录（暂未启用）

在 https://console.cloud.google.com/ 操作：

1. **新建项目**：顶部项目下拉框 → 新建项目，名称 `Kismet`。
2. **OAuth 同意屏幕**：左侧 Google Auth Platform（或"API 和服务 → OAuth 同意屏幕"）
   - 应用名称 `Kismet`，用户支持邮箱填运营邮箱；
   - 用户类型选 **外部（External）**；
   - 在"测试用户（Test users）"中添加允许登录的 Gmail 地址。应用处于"测试中"状态时，只有测试用户能登录；对外开放前需提交 Google 审核发布。
3. **创建 OAuth 客户端**：凭据（Credentials）→ 创建凭据 → **OAuth 客户端 ID** → 应用类型 **Web 应用**
   - 已获授权的 JavaScript 来源：`https://localhost:3001`（本地 HTTPS 开发），部署后追加正式域名（如 `https://kismet.vercel.app`、Preview 固定别名域名）；
   - 已获授权的重定向 URI：同上（以 Circle SDK 实际回调地址为准，启用时由开发核对）。
4. **复制客户端 ID**（形如 `xxxx.apps.googleusercontent.com`）：
   - 粘贴到 Circle Console：Wallets → User Controlled → Configurator → Authentication Methods → Social Logins → Google → **Client ID (Web)**，保存；
   - 配置到前端环境变量 `NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID`（非机密）。

注意：Preview 部署使用动态域名时 Google 回调可能不可用，需要为 Preview 配置固定别名域名并加入上述来源列表。

### 2.3 邮箱验证码登录（暂未启用）

Circle 不负责发送邮件，需要自备 SMTP 发信账号，在 Configurator → Authentication Methods → **Email** 中填写 Host、Port、Username、Password 与发件地址，可选自定义邮件主题与正文。

- 最简方案：Gmail 开启两步验证后生成"应用专用密码"，Host `smtp.gmail.com`，Port `587`；
- 发送失败时 Circle 返回错误码 `155138`，检查 SMTP 配置。
- SMTP 密码只填在 Circle Console，不需要进入本项目任何配置。

## 3. 本项目环境变量

| 变量 | 位置 | 说明 |
|---|---|---|
| `CIRCLE_API_KEY` | 服务端（敏感） | Standard API Key |
| `NEXT_PUBLIC_CIRCLE_APP_ID` | 前端 | Configurator 中的 App ID |
| `CIRCLE_FEE_STRATEGY` | 服务端 | `explicit`（默认）或 `level`（MEDIUM），以测试网上链实测选定 |
| `NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID` | 前端 | 启用 Google 登录时配置 |

PIN 首期的本机探针、浏览器手动规格与验证清单见 [Circle 钱包实测记录](./circle-wallet-findings.md)。

参考：
- [Create your first wallet with social logins](https://developers.circle.com/wallets/user-controlled/create-your-first-wallet-with-social-logins)
- [Build a wallet app (email)](https://developers.circle.com/wallets/user-controlled/create-user-wallets-with-email)
- [Authentication methods](https://developers.circle.com/wallets/user-controlled/authentication-methods)
