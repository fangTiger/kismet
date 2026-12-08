## MODIFIED Requirements

### Requirement: 题库与开市
后台 SHALL 支持新建、编辑、预览题目（链上标题、中英展示标题、2~32 结果、分类、开盘与截止、统一种子 OT 数量与种子支出上限），设为待开市后由运营服务按时开市，并展示开市状态与交易哈希。列表 SHALL 支持按状态、分类、开盘时间查询，按开盘时间排序，分页及多选批量操作。

#### Scenario: 新建题目
- **WHEN** 运营新建题目并设为待开市
- **THEN** 题目出现在待开市列表，开市后显示市场地址

## ADDED Requirements

### Requirement: 模板与文件导入
后台 SHALL 提供加密价格阈值、加密价格区间、体育胜负、事件是否发生、多选一的双语表单与实时卡片预览，支持生成可编辑的标准草稿。加密价格模板 SHALL 默认以 CoinGecko 的 UTC 日线 USD 收盘价为判定依据。价格区间 SHALL 自动生成 2–8 个连续结果。后台 SHALL 支持下载 CSV/JSON 示例、上传文件及从模板批量生成，并展示预检结果。

#### Scenario: 生成同一资产的多道题目
- **WHEN** 运营为一个资产填写多个日期或阈值并生成批次
- **THEN** 生成可预检的逐题草稿并显示预算与行级反馈

### Requirement: 市场图片上传
后台 SHALL 在 Blob 已配置时提供 PNG/JPEG/WebP 上传，服务端验证格式、最多 1 MiB 和 256×256 像素，存至公开 `market-images/<uuid>.<ext>` 并把 URL 填入题目。未配置时 SHALL 仅显示 URL 输入。市场无图时 SHALL 显示分类图标及渐变。

#### Scenario: 未配置 Blob
- **WHEN** 运营打开题目编辑器且未配置 Blob 令牌
- **THEN** 编辑器提供图片 URL 输入
