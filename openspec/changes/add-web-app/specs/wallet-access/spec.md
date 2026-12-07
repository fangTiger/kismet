## ADDED Requirements

### Requirement: Circle 钱包最小可行验证（开发前置）
在实现统一交易执行器之前，SHALL 在 Arc 测试网完成并记录以下验证：EOA 类型用户控制钱包创建；邮箱 OTP 与社交登录（deviceId → deviceToken 流程，Preview 域名回调是否可用）；从 Circle 测试水龙头注资；USDC 授权 + KismetRouter 买入两次合约执行挑战；feeLevel 估算的费用是否满足 Arc 最低 20 gwei；交易状态异步轮询或 webhook；取消与挑战过期后的恢复；ERC-6909 OT 授权与徽章领取挑战；EIP-191 消息签名挑战（用于条款同意与邀请绑定）及其签名可被服务端校验。结论写入 `apps/web/docs/circle-wallet-findings.md`，任一关键项不可行时 MUST 报告并调整方案后再继续。

#### Scenario: 估费不足
- **WHEN** Circle 默认 feeLevel 的 maxFee 低于 Arc 下限
- **THEN** 记录结论并采用可行的费用配置或替代方案，不上线不可用路径

### Requirement: 延迟登录
系统 SHALL 允许未登录浏览；在用户首次点击交易、领奖、领取徽章、生成或绑定邀请码时弹出登录选择：Circle 用户控制钱包（邮箱/社交，主入口）或外部钱包（备选），登录后回到原操作并保留输入。

#### Scenario: 点击买入触发登录
- **WHEN** 未登录用户点击"买入"
- **THEN** 弹出登录选择，登录成功后回到原买入面板且保留输入

### Requirement: Circle 用户控制钱包
系统 SHALL 集成 Circle User-Controlled Wallets：邮箱 OTP 与社交登录采用 deviceId → deviceToken → userToken 流程（PIN 流程仅作备选）；钱包类型为 EOA、链为 ARC-TESTNET；服务端持有 API Key 创建合约执行挑战（授权、买入、卖出、领奖、领取徽章），挑战 MUST 绑定当前会话钱包、白名单合约与方法；前端以 Web SDK 执行挑战并轮询交易状态直至上链；userToken 过期时引导重新登录。

#### Scenario: 邮箱登录后交易
- **WHEN** 新用户以邮箱登录、注资后完成首笔买入
- **THEN** 授权与买入两次挑战完成，交易状态由异步轮询确认成功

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
