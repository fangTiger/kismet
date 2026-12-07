## ADDED Requirements

### Requirement: 后台鉴权
`/admin` SHALL 仅允许白名单地址经签名登录访问；非白名单 MUST 看到无权限页面且不能调用任何后台写接口。

#### Scenario: 非白名单
- **WHEN** 非白名单地址访问 /admin
- **THEN** 显示无权限，且后台 API 返回 403

### Requirement: 题库与开市
后台 SHALL 支持新建、编辑、预览题目（链上标题、中英展示标题、2~32 结果、分类、开盘与截止、统一种子 OT 数量与种子支出上限），设为待开市后由运营服务按时开市，并展示开市状态与交易哈希。

#### Scenario: 新建题目
- **WHEN** 运营新建题目并设为待开市
- **THEN** 题目出现在待开市列表，开市后显示市场地址

### Requirement: 判定与终裁准备
后台 SHALL 列出待判定（已截止）与待终裁（窗口已满）市场；判定时选择结果、填写依据链接并二次确认回显；待终裁市场显示 Safe 交易数据（目标 MultiSendCallOnly、value 0、calldata、operation = 1（DELEGATECALL）、safeTxGas/baseGas/gasPrice 均为 0、gasToken 与 refundReceiver 为零地址、nonce、safeTxHash）并可复制，供 Safe owner 用 `safe-exec.sh` 或 Safe 界面执行。

#### Scenario: 提交判定
- **WHEN** 运营选择结果并确认
- **THEN** 后台显示判定交易哈希与争议窗口截止时间

### Requirement: 告警与偿付面板
后台 SHALL 展示告警列表（级别、类型、次数、最近时间、确认状态）与每个市场的偿付情况（余额、totalMarketCap、差额）。

#### Scenario: 偿付告警可见
- **WHEN** 存在未确认的偿付告警
- **THEN** 面板顶部以醒目样式显示并可标记已确认
