## ADDED Requirements

### Requirement: Circle 钱包最小可行验证（Preview 开放前）
PIN 首期在沙箱以夹具开发，接入 Preview 前 SHALL 在 Arc 测试网记录真实验证：配置实体与用户会话、PIN 和安全问题初始化、EOA 钱包创建、恢复码跨设备恢复、水龙头注资、USDC 授权 + Router 买入两次挑战、两种费用策略是否满足 Arc 最低费用（规范基线 20 gwei）、异步交易状态、取消与过期恢复、ERC-6909 授权、徽章领取、EIP-191 消息签名及服务端验证。结论写入 `apps/web/docs/circle-wallet-findings.md`。关键项不可行时 MUST 报告并调整后再开放。后续启用邮箱 OTP 与社交登录时 SHALL 验证 deviceId → deviceToken 流程、SMTP 与 Preview 回调。
#### Scenario: 估费不足
- **WHEN** Circle 默认 feeLevel 的 maxFee 低于 Arc 下限
- **THEN** 记录结论并采用可行的费用配置或替代方案，不上线不可用路径

### Requirement: 延迟登录
系统 SHALL 允许未登录浏览；在用户首次点击交易、领奖、领取徽章、生成或绑定邀请码时弹出登录选择：Circle 用户控制钱包（PIN，推荐给新手）或外部钱包（备选），登录后回到原操作并保留输入。

#### Scenario: 点击买入触发登录
- **WHEN** 未登录用户点击"买入"
- **THEN** 弹出登录选择，登录成功后回到原买入面板且保留输入

### Requirement: Circle 用户控制钱包
系统 SHALL 首期使用 PIN 与安全问题初始化 EOA / ARC-TESTNET 钱包。登录方式保持可插拔，后续邮箱 OTP 与社交登录采用 deviceId → deviceToken → userToken 流程。服务端持有 API Key，为授权、买入、卖出、领奖与徽章领取创建挑战，挑战 MUST 绑定当前钱包、白名单合约及方法。SDK 执行挑战并轮询交易；userToken 过期时恢复有效应用会话，会话失效时引导重新登录。

#### Scenario: PIN 初始化后买入
- **WHEN** 新用户设置 PIN 和安全问题、注资并完成首笔买入
- **THEN** SDK 分别确认授权与买入，交易状态由异步轮询确认成功

### Requirement: 账户与设备绑定及恢复码
服务端 SHALL 生成高熵用户标识，并通过长期 HttpOnly、Secure、SameSite=Lax Cookie 将浏览器与账户绑定。Cookie MUST 仅包含不透明令牌，库内仅保存令牌与恢复码的哈希。恢复码仅在创建时展示一次，确认保存后继续。恢复 SHALL 按 IP 与账户限流并审计，退出 SHALL 吊销当前会话。

#### Scenario: 新设备恢复账户
- **WHEN** 用户在新设备提交有效恢复码
- **THEN** 为原账户签发独立设备会话，转账和签名仍需 Circle PIN

#### Scenario: 退出设备
- **WHEN** 用户退出当前设备
- **THEN** 当前 Cookie 失效，其他设备的会话和钱包保留

### Requirement: 新用户注资引导
系统 SHALL 在钱包余额不足时显示"领取测试 USDC"引导：展示钱包地址（一键复制）与 Circle 测试水龙头链接（ARC-TESTNET、USDC），并在余额到账后自动刷新进入交易。验收口径统一为：**注资到账后至首笔交易成功 ≤ 60 秒**；注资耗时与含注资总耗时单独统计、不纳入 60 秒验收。

#### Scenario: 余额为零
- **WHEN** 新钱包余额为 0 时点击买入
- **THEN** 显示注资引导而非报错

### Requirement: 外部钱包
系统 SHALL 支持外部钱包（RainbowKit/wagmi，注入钱包与 WalletConnect）；Arc 测试网以自定义链配置（chain id 5042002、RPC、浏览器）；连接到错误网络时 MUST 提示并引导切换；移动端 WalletConnect 对自定义链的支持需实测并记录。

#### Scenario: 错误网络
- **WHEN** 外部钱包连接在其他链
- **THEN** 交易入口禁用并显示"切换到 Arc 测试网"按钮

### Requirement: 统一交易执行器
同一笔业务（授权、买入、卖出、领奖、领取徽章）SHALL 通过统一执行器发出：外部钱包走 wagmi 同步回执，Circle 钱包走挑战 + 异步状态轮询；两者对界面暴露相同状态；每笔有业务幂等键，重复点击不产生重复交易。

#### Scenario: 重复点击
- **WHEN** 用户在交易确认中再次点击提交
- **THEN** 不发起第二笔交易
