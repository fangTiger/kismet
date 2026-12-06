## ADDED Requirements

### Requirement: KismetAdaptor 为唯一判定者
所有题目的 oracle MUST 为 KismetAdaptor；判定、撤销、终裁与超时结算 MUST 只能经 KismetAdaptor 发起。唯一例外是高权限持有方经 ProxyAdmin 升级 Controller 实现进行的应急修复（见 protocol-governance）。Controller MUST 不存在可绕过 KismetAdaptor 的手动终裁路径（flag / finaliseManually）。

#### Scenario: 直接调用 Controller 判定被拒绝
- **WHEN** 任意地址绕过 KismetAdaptor 直接调用 Controller 判定或终裁
- **THEN** 交易 revert

#### Scenario: 手动终裁入口不存在
- **WHEN** 检查 Controller 的 ABI
- **THEN** 不存在 flag、unflag、finaliseManually 等手动终裁函数

### Requirement: 判定须在交易截止后
判定角色 SHALL 能提交判定结果与依据链接，MUST 仅在 `block.timestamp ≥ timestampEnd` 时提交；每次判定（含改判）MUST 重置 `resolvedAt`。

#### Scenario: 截止前判定被拒绝
- **WHEN** 判定角色在 `timestampEnd - 1` 秒判定
- **THEN** 交易 revert

#### Scenario: 截止后成功判定
- **WHEN** 判定角色在 `timestampEnd` 时提交结果 A 与依据链接
- **THEN** 题目进入已判定状态，`resolvedAt` 被记录，发出带依据链接的判定事件

### Requirement: 链上强制争议窗口
除超时结算外，终裁 MUST 仅在 `block.timestamp ≥ resolvedAt + DISPUTE_WINDOW` 时执行；发布部署的 `DISPUTE_WINDOW` 为不可变的 24 小时；终裁前不得领奖。

#### Scenario: 差 1 秒终裁被拒绝
- **WHEN** 终裁角色在 `resolvedAt + 24h - 1` 秒调用终裁
- **THEN** 交易 revert

#### Scenario: 整点终裁成功
- **WHEN** 终裁角色在 `resolvedAt + 24h` 调用终裁
- **THEN** 题目进入已终裁状态，开放领奖

### Requirement: 改判与撤销
终裁前，判定角色 SHALL 能直接改判或撤销判定，但改判次数已用尽（达到 3 次）时撤销 MUST revert（防止「用尽次数后撤销」使题目无法重判而被迫超时结算）；终裁角色（高权限持有方）SHALL 能执行应急改判：不计入改判次数、重置 `resolvedAt`、只能在终裁前对已截止的题目执行；每次判定 MUST 重置 `resolvedAt`；首次判定之后的每一次判定（直接改判，或撤销后再判定）MUST 计入改判次数，每题不超过 3 次；超时结算不受该上限约束。终裁后 MUST 不可改判或撤销。

#### Scenario: 改判后重新计时
- **WHEN** 判定为 A 后 20 小时改判为 B
- **THEN** 终裁最早在改判时刻 + 24 小时执行

#### Scenario: 超过改判上限被拒绝
- **WHEN** 同一题第 4 次改判
- **THEN** 交易 revert

#### Scenario: 改判次数用尽后不能撤销
- **WHEN** 判定者在同一区块连续改判 3 次后尝试撤销
- **THEN** 撤销 revert，题目保持已判定状态，超时结算不可触发

#### Scenario: 终裁角色应急改判
- **WHEN** 改判次数已用尽且判定答案错误，终裁角色执行应急改判为正确答案
- **THEN** 应急改判成功且不计入改判次数，`resolvedAt` 重置，终裁最早在应急改判后 24 小时执行；非终裁角色调用应急改判 revert

#### Scenario: 撤销后再判定计入次数
- **WHEN** 同一题已改判 2 次，判定者撤销后再判定（第 3 次），随后再次尝试撤销或普通改判
- **THEN** 第 3 次成功，之后的撤销和普通改判均 revert

#### Scenario: 同块改判与终裁
- **WHEN** 改判与终裁在同一区块提交，改判先上链
- **THEN** 终裁因窗口未满而 revert

### Requirement: 争议登记
在题目已判定、未终裁期间，任何地址 SHALL 能经 DisputeRegistry 登记争议（建议结果与依据），登记 MUST 上链并发出事件，可按（题目, 登记人）查询；登记不改变判定状态；未判定或已终裁时登记 MUST revert。

#### Scenario: 窗口内登记成功
- **WHEN** 用户在判定后、终裁前登记争议
- **THEN** 争议被记录并可按（题目, 登记人）查询，判定状态不变

#### Scenario: 窗口已满但未终裁时仍可登记
- **WHEN** 判定已满 24 小时但尚未终裁，用户登记争议
- **THEN** 登记成功，且不阻止随后的终裁

#### Scenario: 未判定时登记被拒绝
- **WHEN** 用户对未判定题目登记争议
- **THEN** 交易 revert

### Requirement: 超时结算
当 `block.timestamp ≥ max(timestampEnd + 7 天, lastUnresolvedAt + DISPUTE_WINDOW)` 且题目处于未判定状态（含撤销判定之后），任何地址 SHALL 能触发超时结算（`lastUnresolvedAt` 为该题最近一次撤销判定的时间，从未撤销时为 0）：在同一交易中以"当前全部结果"位掩码判定并终裁，不经争议窗口；各结果 OT（含 treasury 持有的种子 OT）按持有比例分配奖池，领取额按与常规领奖相同的滚动兑付规则计算（各份应得比例相同，实际金额存在取整级差异，余数归最后领取者）；已收手续费与赎回税不退还。

#### Scenario: 7 天后触发成功
- **WHEN** 题目截止已过 7 天且未判定，任意地址调用超时结算
- **THEN** 题目终裁为全部结果获胜，持有者可按 OT 比例领取

#### Scenario: 差 1 秒被拒绝
- **WHEN** 在 `timestampEnd + 7 天 - 1` 秒调用超时结算
- **THEN** 交易 revert

#### Scenario: 已判定时不能超时结算
- **WHEN** 题目处于已判定未终裁状态，调用超时结算
- **THEN** 交易 revert

#### Scenario: 撤销判定后须再等一个争议窗口
- **WHEN** 截止已过 7 天，判定者撤销一个已判定未终裁的题目，随后立即有人调用超时结算
- **THEN** 交易 revert；撤销满 DISPUTE_WINDOW 后仍未重新判定时，超时结算成功

#### Scenario: 撤销后的窗口内重新判定可阻止超时结算
- **WHEN** 撤销后 DISPUTE_WINDOW 内，高权限持有方更换判定密钥并重新判定该题
- **THEN** 随后的超时结算 revert，题目按新判定走争议窗口与终裁
