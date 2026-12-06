## ADDED Requirements

### Requirement: 签名授权领取徽章
用户 SHALL 能凭后端签发的 EIP-712 签名免费领取早期测试者徽章；签名 MUST 绑定领取地址、徽章类型与过期时间，过期或被篡改的签名 MUST revert。

#### Scenario: 有效签名领取成功
- **WHEN** 用户提交绑定自己地址且未过期的有效签名
- **THEN** 用户获得 1 枚徽章，发出领取事件

#### Scenario: 冒用他人签名被拒绝
- **WHEN** 地址 B 提交签发给地址 A 的签名
- **THEN** 交易 revert

### Requirement: 每地址每类徽章限领一枚
同一地址对同一徽章类型 MUST 只能领取一次。

#### Scenario: 重复领取被拒绝
- **WHEN** 已领取过的地址再次提交有效签名
- **THEN** 交易 revert

### Requirement: 不可转让
徽章 MUST 不可转让（ERC-5192 locked），任何转账与授权转账 MUST revert；徽章 MUST 不提供任何积分加成。

#### Scenario: 转账被拒绝
- **WHEN** 持有者尝试把徽章转给其他地址
- **THEN** 交易 revert
