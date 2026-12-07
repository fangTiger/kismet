## ADDED Requirements

### Requirement: 资格判定
系统 SHALL 按可配置规则判定早期测试者徽章资格，默认：测试网期间经 KismetRouter 完成至少 1 笔交易的地址；系统地址不具资格。

#### Scenario: 有交易的地址
- **WHEN** 地址已完成 1 笔买入
- **THEN** 资格查询返回"可领取"

### Requirement: 签名签发
对有资格且链上未领取的地址，系统 SHALL 用徽章签名者私钥签发 EIP-712 `Claim(recipient, badgeType, expiry)`（域含 chainId 5042002 与 Badge 合约地址），有效期默认 15 分钟。由于合约要求 `msg.sender == recipient`，签名对他人无用，签发接口无需额外的地址控制权证明，但 MUST 按地址与 IP 限流；已链上领取的地址 MUST 不再签发。

#### Scenario: 签发签名
- **WHEN** 有资格地址请求签名
- **THEN** 返回 expiry 与签名，前端可直接调用 `claim`

#### Scenario: 已领取
- **WHEN** 地址已在链上领取该类型徽章
- **THEN** 不再签发并返回"已领取"
