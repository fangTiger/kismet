---
name: arc-long-term-direction
description: 用户在 Arc 的长期项目已定为 Kismet（42 式事件市场，先测试网），以及选型约束与决策演进
metadata:
  node_type: memory
  type: project
  originSessionId: 39d650b9-4bd0-47f2-aaa7-c97992f7f8d4
  modified: 2026-12-06T09:14:58.815Z
---

用户（GitHub fangTiger）想在 Arc 做一个长期主流产品，符合 Circle/Arc 官方方向。硬约束：几乎无资金、无 B2B 人脉、靠自助获客；用户对过往作品都不满意，不要拿既有作品当优势。

**2026-12-06 已拍板：Kismet**——42.space 式事件市场（结果代币+联合曲线+奖池结算），fork 42 GPL-3.0 合约，先上 Arc 测试网、暂不审计（主网前必须审计）。设计文档：docs/plans/2026-12-06-kismet-design.md（Float Desk、创作者付费两份旧文档已作废）。

关键决策：第一版只做事件市场+价格区间市场（30 秒快速轮次 W7 后评估）；仅管理员开市；管理员判定+链上强制 24h 争议窗口；积分=42 结构+防刷补丁（测试网 XP）；测试网发免费不可转让徽章，付费 NFT 主网前定；Circle 用户控制钱包为主+外部钱包；文案用"信息市场"；不承诺空投。

**Why:** 预测市场是 Builders Fund/Grants 点名方向；用户自己看好 42；奖池+曲线不需做市资金。
**How to apply:** 用户喜欢重大决策让 Claude + Codex(exec) 双评审达成共识再定；Codex 调用要加 `< /dev/null` 且 `-o` 用绝对路径。下一步是 OpenSpec 提案 + 实施计划。
