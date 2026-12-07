## ADDED Requirements

### Requirement: 延迟登录
系统 SHALL 允许未登录浏览；在用户首次点击交易、领奖、领取徽章或生成邀请码时弹出登录选择：Circle 用户控制钱包（邮箱/社交，主入口）或外部钱包（备选）。

#### Scenario: 点击买入触发登录
- **WHEN** 未登录用户点击"买入"
- **THEN** 弹出登录选择，登录成功后回到原买入面板且保留输入

### Requirement: Circle 用户控制钱包
系统 SHALL 集成 Circle User-Controlled Wallets：服务端以 API Key 创建用户与用户令牌（API Key 不下发浏览器），前端以 Web SDK 完成登录、PIN/确认与合约调用挑战；钱包在 Arc 测试网创建；交易（授权、买入、卖出、领奖、领取徽章）通过合约执行挑战完成。

#### Scenario: 邮箱登录后交易
- **WHEN** 新用户以邮箱登录并完成首笔买入
- **THEN** 系统为其创建 Arc 测试网钱包，买入通过合约执行挑战完成

### Requirement: 外部钱包
系统 SHALL 支持外部钱包（RainbowKit/wagmi，含 WalletConnect）；连接到错误网络时 MUST 提示并引导切换到 Arc 测试网（chain id 5042002）。

#### Scenario: 错误网络
- **WHEN** 外部钱包连接在其他链
- **THEN** 交易入口禁用并显示"切换到 Arc 测试网"按钮

### Requirement: 签名体验实测与降级
上线前 SHALL 按设计文档 7.1 的 6 项清单实测 Circle 钱包签名体验并记录结论；任一项不达标时 MUST 保留逐笔确认，或改用 Modular（批量授权+交易）方案。

#### Scenario: 实测不达标
- **WHEN** 关闭确认界面后仍需逐笔确认或会话过短
- **THEN** 记录结论并保留逐笔确认，不以静默签名替代
