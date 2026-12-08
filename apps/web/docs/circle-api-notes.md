# Circle 用户控制钱包接口要点（2026-12-08 摘自官方文档）

基础地址 `https://api.circle.com`。所有请求头 `Authorization: Bearer ${CIRCLE_API_KEY}`（格式 `PREFIX:ID:SECRET`，测试网前缀 `TEST_API_KEY`）；涉及具体用户的请求另加 `X-User-Token: ${userToken}`；可选 `X-Request-Id`（UUID）用于追踪。

## 用户与会话（PIN 流程）

| 步骤 | 接口 | 说明 |
|---|---|---|
| 创建用户 | `POST /v1/w3s/users`，体 `{ userId }` | `userId` 由应用生成，至少 5 个字符；返回 `id`、`pinStatus`、`status` |
| 签发会话 | `POST /v1/w3s/users/token`，体 `{ userId }` | 返回 `userToken`（短期 JWT）与 `encryptionKey`（SDK 执行挑战需要） |
| 初始化并建钱包 | `POST /v1/w3s/user/initialize`（需 `X-User-Token`），体 `{ idempotencyKey, accountType, blockchains: ["ARC-TESTNET"] }` | 新用户返回 `challengeId`，由 SDK 执行（用户设置 PIN 与安全问题）；已初始化用户返回错误码 `155106` |
| 查询钱包 | `GET /v1/w3s/wallets`（需 `X-User-Token`） | 返回地址与链 |
| 应用配置 | `GET /v1/w3s/config/entity` | 返回 `appId`，可用于校验 Key |

- 账户类型：ARC-TESTNET 支持 `EOA`、`SCA`（及模块化钱包的 MSCA）；**未指定时默认 EOA**。Kismet 使用 `EOA`（Arc 以 USDC 付 gas，无需代付；避免 ERC-1271/6492 签名校验问题）。
- 费用参考（官方 gas fees 页）：Arc 测试网 EOA 创建免费，转账约 0.001284 USDC；SCA 首次外发时懒部署约 0.003551 USDC。
- Circle Gas Station 支持 Arc 测试网与主网（本项目暂不使用）。

## 挑战（需 `X-User-Token`，返回 `data.challengeId`，由前端 SDK `execute` 执行）

### 合约执行 `POST /v1/w3s/user/transactions/contractExecution`
- 必填：`idempotencyKey`（UUID v4，重复使用返回原响应）、`contractAddress`；
- 钱包：`walletId`，或 `walletAddress` + `blockchain`（二选一）；
- 调用：`abiFunctionSignature` + `abiParameters`（如 `approve(address,uint256)`），或 `callData`（`0x` 偶数长度十六进制），二者互斥；
- 可选：`amount`（payable 原生币）、`refId`（业务引用，建议填业务幂等键）；
- 费用（互斥）：`feeLevel`（LOW|MEDIUM|HIGH）；或 EIP-1559 的 `gasLimit` + `priorityFee` + `maxFee`（三者同时提供）；或非 1559 的 `gasLimit` + `gasPrice`。**Arc 要求显式小费且有最低 gas 价格，需实测 feeLevel 是否满足，否则用显式 1559 参数。**

### 签名消息（EIP-191）`POST /v1/w3s/user/sign/message`
- 体：`message`（必填）、`walletId` 或 `walletAddress` + `blockchain`、`encodedByHex`（默认 false）、`memo`；
- 签名结果经 SDK `execute` 回调 `result.data.signature` 返回。

### 其他
- 签名交易：`POST /v1/w3s/user/sign/transaction`（`rawTransaction` 或 `transaction`）。
- 签名 EIP-712：以官方文档为准（本项目徽章领取为链上 `claim` 合约执行，不需要用户签 typed data）。

## 交易状态 `GET /v1/w3s/transactions/{id}`（需 `X-User-Token`）
- `state`：`INITIATED` | `CLEARED` | `QUEUED` | `SENT` | `STUCK` | `CONFIRMED` | `COMPLETE` | `FAILED` | `DENIED` | `CANCELLED`；
- 关键字段：`txHash`、`refId`、`blockHeight`、`operation`（CONTRACT_EXECUTION 等）、`errorReason`、`errorDetails`、`networkFee`、`contractAddress`、`abiFunctionSignature`；
- 列表：`GET /v1/w3s/transactions`（可按 refId 等筛选，以官方文档为准）。

## Web SDK `@circle-fin/w3s-pw-web-sdk`（已安装 1.1.11，包内含 `docs/` 与 `examples/`）

```ts
const sdk = new W3SSdk({
  configs: {
    appSettings: { appId },
    authentication: { userToken, encryptionKey },
    // socialLoginConfig: { google: { clientId, redirectUri } }  // 启用 Google 时
  },
  socialLoginCompleteCallback: (error, result) => {},
});
sdk.setAuthentication({ userToken, encryptionKey });
sdk.execute(challengeId, (error, result) => {
  // error: { code, message }
  // result: { type, status, data }，status: COMPLETE | IN_PROGRESS | FAILED | EXPIRED | PENDING
  // data: 签名类含 signature；交易类可含 signature、txHash、signedTransaction
});
```
- **仅浏览器端**：必须在 `'use client'` 组件的 `useEffect` 中动态导入与实例化，不得在服务端组件导入。
- 可定制：`setCustomSecurityQuestions`、`setResources`、`setThemeColor`、`setLocalizations`。

## 错误码（部分）
- `155106`：用户已初始化；
- `155138`：邮件发送失败（检查 SMTP）。

参考：
- https://developers.circle.com/wallets/user-controlled/create-your-first-wallet-with-pin
- https://developers.circle.com/api-reference/wallets/user-controlled-wallets/create-user-transaction-contract-execution-challenge
- https://developers.circle.com/api-reference/wallets/user-controlled-wallets/sign-user-message
- https://developers.circle.com/api-reference/wallets/user-controlled-wallets/get-transaction
- https://developers.circle.com/wallets/user-controlled/web-sdk
- https://developers.circle.com/wallets/account-types 、https://developers.circle.com/wallets/gas-fees
