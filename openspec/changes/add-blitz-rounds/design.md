## Context

[v2 共识与用户决定](../../../docs/plans/2026-12-08-blitz-design-v2.md)记录初始设计。本文纳入后续主持人决定的审计修复。

## Goals / Non-Goals

C1 交付可在本地验证的独立合约、测试与部署工具。后续任务交付价格服务、索引、XP 和前端。Arc 测试网采用 60 秒彩池。主网的 30 秒实时定价需要独立价格验证、合规评估和新合约。

## Decisions

### 时间、资产与参数

轮次从 0 开始。整数 UTC 分钟 `genesis` 固定。构造时要求 `genesis + period > block.timestamp`，且至多为当前或下一个 UTC 整分钟。`open_N = genesis + 60N`、`lock_N = open_N + 60`、`close_N = lock_N + 60`。下注区间是 `[open, lock−2)`，预期轮号防止迟到交易跨轮。轮 N 与 N+1 分别计价和受注。BTC、ETH、SOL 按顺序编码为 bytes32，部署精度为 `1e8`，价格上界为 `1e18` 个缩放单位，构造时校验上界平方可用 uint256 表示。

参数默认协议费 100 bps、集成方费 60 bps、最小 1 USDC、单人累计 50 USDC、单轮总池 1000 USDC、每个结果单轮 500 USDC。配置要求每个结果的上限小于总池上限。最低下注硬下限为 0.01 USDC，费率合计上限为 500 bps。配置从下一轮生效，创世前调整可从第 0 轮生效。同一轮内多次更新合并到同一个生效轮。轮次首笔成功下注固定配置和签名者，即使当轮此前没有任何下注，更新也要等下一轮。

### 状态和退款

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Pending: 首笔有效下注
    Pending --> Pending: 锁定并等待结算
    Pending --> Settled: 窗口内验签通过且 0 < W < T
    Pending --> Refundable: W = 0 / W = T / 超时 / Guardian / 签名作废 / 双签 / 签名者隔离
    Settled --> Refundable: 首笔有权领取前的签名作废或双签
    Settled --> Settled: 领取后锁定裁决，继续派彩
    Refundable --> Refundable: 拉取全额退款
```

测试网结算窗口为 `[close+10s, close+6h)`。赢家从 `close+claimDelay` 起可领取，测试网固定为 120 秒，构造时要求 `settleMinDelay ≤ claimDelay ≤ 1 天`。从尾价证据首次可提交起，到赢家领取开始前，可举证窗口至少为 `claimDelay − settleMinDelay`，测试网为 110 秒。证据可以在结算前提交。等待期内 `settleAndClaim` 可完成结算并返回零，批量 `claim` 跳过尚未开放的派彩，两者均照常支付退款。签名作废与双签可撤销尚无赢家领取的结算。首笔赢家实际领取后，裁决锁定，其余赢家按原裁决领取。

到期或轮次快照中的签名者被隔离时，待结算轮可被任何人标记退款，领取也可自动触发转换。暂停时，`settleAndClaim` 对仍需价格结算的待决轮回滚，可退款的待决轮仍直接退款。Guardian 只能作废待结算轮。退款轮状态不可逆。

### 取价与签名

从已归档的 Coinbase 和 Kraken USD 交易对读取 `[t−60,t)` 的已收盘分钟线，偏差在约定阈值内取两源均值。每 15 分钟补录，缺数据或偏差超限时签作废。服务在 `t+10s` 之后，按部署域与 `t` 唯一锁定负载，先落库再签名，并公开相同签名包与可复算的原始响应哈希。首价严格对应 lock，尾价严格对应 close，两者的原始数据窗口均由边界定义。

- 域为 EIP-712 `name = KismetBlitz`、`version = 1`、当前 `chainId`、当前 `verifyingContract`。
- `Snapshot(uint64 t,uint256[3] prices,bytes32 evidenceHash)`。固定数组哈希为三个连续的 32 字节价格字的 keccak256。
- `VoidSnapshot(uint64 t,bytes32 evidenceHash)`，独立类型哈希。
- 同一边界最多关联两轮。配置未变时可复用同一签名包。签名者轮换跨过共享边界时，服务对该边界使用同一个规范负载，分别收集两位轮次签名者的签名。
- 双签证据允许两份 Snapshot，或同一边界的一份 Snapshot 与一份 VoidSnapshot。两份负载须有不同摘要、同一恢复地址，边界须合法且至少已过签名延迟。空边界、没有匹配的轮次或价格越界均可证明冲突。匹配的 Pending 轮与尚无赢家领取的 Settled 轮须作废。按签名者和排序后的摘要对去重，首次提交发证明事件，隔离状态首次改变时发隔离事件。隔离后该地址停止收注、结算与主动签名作废，可继续提交历史双签证据。Safe 可轮换到未隔离的签名者。
- 判胜比较 `end_i × start_j` 和 `end_j × start_i`，取精确并列。资产全部下跌时仍由最高比值获胜。

### 资金守恒

设总池 `T`、赢家累计实押 `W`、用户跨获胜结果合并的实押 `s`。有效轮计提 `F = floor(T × (protocolBps + integratorBps) / 10000)`，奖池 `P = T−F`。用户的派彩固定为 `floor(P × s / W)`。退款轮按存入原额领取且免费。由于 `F ≤ 0.05T` 且 `W ≤ T`，每名赢家派彩至少为 `floor(0.95s)`。下注硬下限保证派彩为正。

每笔下注同时增加 `outstanding` 和待结算押金。有效结算把 `F` 从 `outstanding` 转为 `feesAccrued`，首笔有效领取才将该轮费用变为可提取。作废若撤销结算，反向转账簿条目，恢复总池退款负债。领取减去转账金额。轮次累计记录已领中奖本金和支付总额。累计中奖本金等于 `W` 时，所有赢家已领，将 `P−paid` 从 `outstanding` 转为可提取费用。按快照费率拆分费用及余尘，协议份额向下取整，余数给集成方。双费率为零时余尘归协议。计提费和余尘释放到可提取余额时分别发 `FeesReleased`，同笔领取的释放事件在 `Claimed` 前。无对手盘时直接发 `RoundVoided(NoCounterparty)`。索引器按日志顺序处理 `RoundSettled` 到 `RoundVoided` 的状态回退，并冲正原结算贡献。

因为所有赢家的 `s` 之和是 `W`，各笔向下取整之和小于或等于 `P`。每笔只用固定的 `P,W,s`，所以任意顺序到账一致，余尘也一致。全局始终满足 `balance ≥ outstanding + feesAccrued`。待结算押金已计入 `outstanding`，提取时以 `balance − 已结算未付负债 − 待结算押金` 为总上界，并只提取已经不可逆的两个费用账户，保留尚可撤销的费用。由领取者拉取，结算和单个轮次领取都不遍历参与者。

## Risks / Trade-offs

| 威胁 | 对策与剩余限制 |
|---|---|
| 签名者伪造价格或选择性拒签 | 独立保存签名密钥，限额、暂停、双签证据及无许可超时退款。测试网有 110 秒的领取前举证窗口。取价继续依赖单签，缺少可提交证据时仍依赖信任、暂停和超时退出。 |
| 多实例签出不同包、签名跨域使用 | 数据库唯一约束加锁，归档可复算，严格校验域、边界、签名者、价格上界。 |
| 押注交易跨轮、区块时间偏移 | 半开下注窗口、2 秒缓冲和调用者指定轮次，前端使用链头校准。 |
| 金库转账失败、用户拉黑或重入 | 用户拉取与费用提取独立，SafeERC20、先记账后转账、重入锁，单笔交易失败保留原负债。 |
| 自对押刷量 | XP 仅计有效轮，每账户每轮取最高结果投入，另设周上限。 |

## Migration Plan

Arc 使用 `run(address,address)`，按价格签名者、Guardian 的顺序传参。脚本从现有部署记录读取 `config.highPriv`、`config.safeOwners`、`config.guardian`、部署者和费地址。广播前核验 Safe 的代理运行时代码、已知 v1.4.1 单例、2 签阈值与 3 个预期 owner 的集合。Guardian 必须是与部署记录一致的专用 EOA，与 Safe、部署者、热钱包和签名者分离。价格签名者与上述角色、徽章签名者、协议金库、集成方和脚本调用者分离。任一必需字段缺失即拒绝。实际 Guardian 和预期 Safe owner 集合需由主持人确认后写入部署记录。

`script/deploy-blitz.sh record <签名者> <Guardian>` 从本地广播文件读取 CREATE 哈希，通过 Cast 校验 Arc RPC 的交易发送者、完整构造输入、回执和区块，再调用 `record(address,address)`。Solidity 复核本地回执、构造输入、角色与 Safe 以及链上构造日志。它用同编译产物和构造参数生成参考运行时代码，按合约地址重建 EIP-712 缓存，和链上完整代码哈希比较，并核对当前默认参数。生成的 Blitz 清单包含 `config.guardian` 和 `config.claimDelay`。新版本另行部署，旧地址继续开放领取。

## Open Questions

后续阶段需确认双源偏差的精确分母和阈值（v2 建议 0.5%）、Blitz XP 周上限、实际测试网签名者及主网报告供应商和合规结论。
