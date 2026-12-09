# Kismet 链下服务

Next.js 16 App Router 在 Vercel 上提供 Arc 测试网（链 ID 5042002）的读 API、用户写入、运营后台和调度入口。发布合约和演练合约各自使用独立的 Neon 数据库。演练库供 Preview 和 Development 共用，其中只有 `staging` 分支的 Preview 执行自动运营。

## 架构与目录

| 路径 | 职责 |
| --- | --- |
| `src/app/api/` | 读 API、RPC 代理、回执入库、SIWE 后台和调度入口 |
| `src/server/db/`、`drizzle/` | Neon 或本地 Postgres 请求级连接、Drizzle schema、事务锁、租约和迁移 |
| `src/server/indexer/`、`src/server/read/` | 按序抓取链上日志、维护游标和派生表、提供读模型 |
| `src/server/operations/`、`src/server/admin/` | 题库、热钱包运营交易、Safe 终裁导出、后台会话和审计 |
| `src/server/monitoring/`、`src/server/points/`、`src/server/users/` | 偿付及治理告警、周 XP 和邀请加成、用户签名和徽章签发 |
| [kismet-sdk](../../packages/kismet-sdk)、[kismet-api](../../packages/kismet-api) | 两套部署地址和 ABI、RPC 客户端、交易发送、Zod 契约与 OpenAPI |
| [vercel.json](vercel.json)、[GitHub Actions](../../.github/workflows) | 路径调度、外部心跳和加密备份 |

索引先发现新市场，再按区块顺序写入原始日志、派生数据和游标。调度以数据库租约互斥，热钱包交易按发送地址串行，签名后的交易先落库再广播。周 XP 以 UTC 周四 00:00 划周，索引覆盖周末加一小时后才会固化规则快照和结果。

页面、钱包和自动化浏览器测试见 [前端开发与验证](docs/frontend.md)。本地 Postgres 沿用现有迁移，先创建数据库，再从仓库根目录运行下列命令。应用自动为 `localhost`、`127.0.0.1` 或 `::1` 选择 `pg`，也可用 `DATABASE_DRIVER=pg` 显式选择。

```bash
DATABASE_URL='postgresql://localhost:5432/kismet' pnpm --filter web exec drizzle-kit migrate
```

## 环境变量

在 Vercel 把标记「是」的变量存为 Secret。每套部署使用自己的密钥。Vercel 系统变量需对应用可见，尤其是 `VERCEL_ENV` 和 `VERCEL_GIT_COMMIT_REF`。

| 名称 | 敏感 | Production | `staging` Preview | 其他 Preview |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` | 是 | 发布 Neon 库 | 演练 Neon 库 | 演练 Neon 库，应用只读 |
| `KISMET_DEPLOYMENT` | 否 | `release` | `drill` | `drill` |
| `KISMET_LOCAL_BLITZ_DEPLOYMENT` | 否 | 留空 | 留空 | 留空 |
| `CRON_SECRET` | 是 | 随机 Bearer 凭据 | 另生成随机凭据，限本分支 | 留空 |
| `HOT_WALLET_PRIVATE_KEY` | 是 | 发布钱包，Safe 接受移交后配置 | 独立演练钱包，限本分支 | 留空 |
| `BADGE_SIGNER_PRIVATE_KEY` | 是 | 发布签名者 | 独立演练签名者，限本分支 | 留空 |
| `BLITZ_SIGNER_PRIVATE_KEY` | 是 | Blitz 独立签名者，使用权威数据库的运行环境配置 | 默认留空 | 留空 |
| `FINALISER_SAFE_ADDRESS` | 否 | 发布终裁 Safe | 演练终裁 Safe | 可沿用 Preview 配置 |
| `RESTRICTED_COUNTRIES` | 否 | 逗号分隔国家代码，默认 `US`，空值允许所有地区 | 同口径 | 同口径 |
| `TRUST_PROXY` | 否 | Vercel 自动信任平台地理头，本地可信反代可用 `true` 启用 | 同口径 | 本地默认关闭 |
| `RESTRICT_READS` | 否 | 默认拦截受限地区的全部页面，`false` 允许条款、风险提示、排行榜页面。读 API 保持可用 | 同口径 | 同口径 |
| `ADMIN_ALLOW_RESTRICTED` | 否 | 默认 `false`，设为 `true` 后允许受限地区访问 `/[locale]/admin` 及子页，仍须通过 SIWE 与白名单校验 | 同口径 | 同口径 |
| `TERMS_VERSION`、`TERMS_CONTENT_HASH` | 否 | 同时未配置时使用仓库正文派生值。若覆盖须同时配置，版本或哈希不一致时服务端记录告警，页面暂停签署 | 同口径 | 同口径 |
| `ADMIN_SIWE_URI` | 否 | 后台实际访问的 HTTPS URI | 演练后台固定的 HTTPS URI | 留空 |
| `ADMIN_ALLOWED_ADDRESSES` | 否 | 逗号分隔的运营 EOA 白名单 | 演练 EOA 白名单 | 留空 |
| `ARC_TESTNET_RPC_URL`、`ARC_TESTNET_FALLBACK_RPC_URL` | 含凭据时是 | 可选主备 RPC，主地址默认 Arc 公共 RPC | 可选独立配额 | 公共 RPC 或单独的读配额 |
| `ARC_RPC_URL`、`ARC_RPC_FALLBACK_URL` | 含凭据时是 | 可选运营主备 RPC，优先于对应的 `ARC_TESTNET_*` 变量 | 可选演练独立配额 | 留空 |
| `TX_EXTERNAL_NONCE_CONFIRMATION_MS` | 否 | 外部 nonce 消耗确认期，默认 120000 毫秒 | 可选演练覆盖 | 留空 |
| `RESOLUTION_RECEIPT_WAIT_MS` | 否 | 判定提交的回执等待预算，默认 8000 毫秒，取值 0 至 8000 | 可选演练覆盖 | 留空 |
| `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID` | 是 | 可选，同时设置才推送 | 留空，查演练后台告警 | 留空 |
| `MARKET_OPEN_LEAD_SECONDS`、`SAFE_FINALISE_BATCH_SIZE` | 否 | 开市提前秒数，默认 7200。单批终裁市场数，默认且最多 10 | 可选演练覆盖 | 留空 |
| `INDEX_SEGMENT_SIZE`、`INDEX_RECEIPT_MAX_BLOCKS` | 否 | 索引分段默认及最大 10000 区块，即时回补上限默认 5000 区块 | 可选演练覆盖 | 按读环境默认值 |
| `INDEX_READ_CONCURRENCY`、`ARC_RPC_TIMEOUT_MS` | 否 | 索引并发默认 4，索引、监控与运营单次 RPC 超时默认 8000 毫秒 | 可选演练覆盖 | 按读环境默认值 |
| `SCHEDULE_INDEX_LEASE_WAIT_MS` | 否 | 调度索引的租约重试预算，默认 15000 毫秒，可配 10000 至 20000 | 可选演练覆盖 | 留空 |
| `MONITOR_MIN_WALLET_USDC` | 否 | 热钱包告警阈值，默认 `100000000`（100 USDC） | 建议从 `5000000`（5 USDC）起，按开市种子款和补资频率调整 | 留空 |
| `MONITOR_INDEX_DELAY_MS`、`MONITOR_PENDING_TIMEOUT_MS`、`ALERT_COOLDOWN_MS` | 否 | 分别默认 30 分钟、15 分钟、60 分钟，单位毫秒 | 可选演练阈值 | 留空 |
| `MONITOR_ROLE_ALLOWLIST`、`MONITOR_EXPECTED_BADGE_SIGNER` | 否 | 可选角色名单覆盖（`[{contract, role, accounts}]`）和预期徽章签名者地址 | 默认按运行时密钥推导，可用演练地址覆盖 | 留空 |
| `XP_RULES`、`XP_SYSTEM_ADDRESSES` | 否 | 可选版本化规则 JSON、额外排除的系统地址（逗号分隔） | 可选演练覆盖 | 与演练读口径一致 |
| `BADGE_MINIMUM_TRADES`、`BADGE_TYPE` | 否 | 徽章资格最低成交笔数及类型，分别默认 1 | 可选演练覆盖 | 与演练读口径一致 |
| `VERCEL`、`VERCEL_ENV`、`VERCEL_GIT_COMMIT_REF` | 否 | Vercel 注入，环境为 `production` | Vercel 注入，环境为 `preview`，分支为 `staging` | Vercel 注入，环境为 `preview` |
| `TRUST_PROXY` | 否 | Vercel 使用平台地址头 | 同左 | 同左 |

本地仅在可信反向代理已清洗转发头时设置 `TRUST_PROXY=true`。后台 SIWE 的 nonce 和 login 接口分别按 IP 每分钟最多接受 30 次请求。Circle App ID 和 API Key 由 [add-web-app](../../openspec/changes/add-web-app/proposal.md) 接入，当前链下服务没有对应环境变量。接入后把演练凭据限定在 `staging`，API Key 存为服务端 Secret。Safe owner 与执行者私钥仅由操作者在本机执行 Safe 交易时注入。

| 使用位置 | 名称 | 敏感 | 用途 |
| --- | --- | --- | --- |
| GitHub 仓库 Secret | `BACKUP_DATABASE_URL` | 是 | Production Neon 直连 URL，使用专用只读角色 |
| GitHub 仓库 Variable | `BACKUP_AGE_RECIPIENT` | 否 | age 后量子混合公钥，以 `age1pq1` 开头 |
| GitHub 仓库 Variable | `PRODUCTION_STATUS_URL` | 否 | Production HTTPS `/api/status` URL，供外部心跳使用 |
| GitHub 仓库 Secret | `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID` | 是 | 可选外部心跳通知，未配置或推送失败时工作流使用 GitHub Issue |
| 本机恢复 | `RESTORE_DATABASE_URL`、`RESTORE_PRODUCTION_HOST` | URL 是，主机名否 | 目标直连 URL 和当前生产库主机名，远程恢复需提供当前生产主机名 |
| 本机执行 Safe | `SAFE_OWNER_1_PRIVATE_KEY`、`SAFE_OWNER_2_PRIVATE_KEY`、`SAFE_EXECUTOR_PRIVATE_KEY` | 是 | 两位 Safe owner 签名和执行者发送交易 |

### Blitz 价格与结算

`release` 与 `drill` 使用同一个 Arc Blitz 合约。签名私钥必须独立于热钱包和徽章签名者，并且只在连接该签名域权威数据库的运行环境配发。由于发布库和演练库分开，默认仅发布环境开启 Blitz 签名。轮换、新实例或迁移须使用同一份权威负载及签名历史。

本地选择 `KISMET_DEPLOYMENT=local` 时，可注入与 `contracts/deployments/5042002.blitz.json` 同形的 `KISMET_LOCAL_BLITZ_DEPLOYMENT`；定点精度与价格上界允许传十进制字符串。需使用链 ID 5042002 的回环 RPC 和清单内的真实合约地址。留空即跳过 Blitz 调度。

调度先补录最近 20 根合格分钟线，有热钱包和签名密钥才执行结算兜底。发布调度每 15 分钟触发，staging 调度沿用每 30 分钟触发。公开快照入口为 `GET /api/blitz/snapshots/{t}`，证据中引用的原始响应由 `GET /api/blitz/evidence/{rawKeccak}` 按字节提供。两个入口均按 IP 限流。

## 本地端到端验证

使用本机 Node.js 22+、Arc 测试网演练合约和 Vercel **Development** 配置所指向的 Neon 演练库。若演练库尚未迁移，确认数据库目标后，在已导出 `DATABASE_URL` 的终端运行 `pnpm --filter web exec drizzle-kit migrate`。

| 用途 | 变量 |
| --- | --- |
| 服务和调度 | `DATABASE_URL` 指向 Development Neon，`KISMET_DEPLOYMENT=drill`，`CRON_SECRET` 用本地演练凭据 |
| 后台登录 | `ADMIN_SIWE_URI=https://localhost:3001`，`ADMIN_ALLOWED_ADDRESSES` 包含本地后台账号 EOA |
| 链上运营和徽章 | `HOT_WALLET_PRIVATE_KEY`、`BADGE_SIGNER_PRIVATE_KEY` 使用链上已授权的演练密钥。若演练终裁 Safe 与部署记录不同，设置 `FINALISER_SAFE_ADDRESS` |
| 条款和 RPC | 调用本地端到端脚本时设置 `TERMS_VERSION`、`TERMS_CONTENT_HASH`，与服务端使用相同值。可选 `ARC_RPC_URL`、`ARC_RPC_FALLBACK_URL`，主地址默认 Arc 公共 RPC |
| 脚本账号 | `E2E_ADMIN_KEY` 对应后台白名单 EOA，`E2E_USER_KEY` 对应尚无交易的演练账号，`DRILL_TRADER_PRIVATE_KEY` 对应已有索引成交的演练账号。可选 `E2E_BASE`，默认 `https://localhost:3001` |

后台 SIWE 要求 HTTPS。本机启动进程时取消 `VERCEL_ENV` 设置，使本地后台和调度可用。以下命令从仓库根目录运行。

```bash
cert_dir=$(mktemp -d)
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 7 \
  -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
  -keyout "$cert_dir/localhost-key.pem" -out "$cert_dir/localhost.pem"

env -u VERCEL_ENV TRUST_PROXY=true ADMIN_SIWE_URI=https://localhost:3001 \
  pnpm --filter web dev --experimental-https \
  --experimental-https-key "$cert_dir/localhost-key.pem" \
  --experimental-https-cert "$cert_dir/localhost.pem" -p 3001
```

可在另一个终端手动触发 `GET /api/cron/tick`，附上 `Authorization: Bearer <CRON_SECRET>`。用 `/api/status` 检查已提交水位和链头，首次回补可分多轮完成。热钱包已配置时，手动调度也会运行演练运营交易。

导出脚本账号和条款变量后，从仓库根目录运行以下命令。

```bash
NODE_TLS_REJECT_UNAUTHORIZED=0 node --experimental-strip-types apps/web/scripts/e2e-local.mts
```

`NODE_TLS_REJECT_UNAUTHORIZED=0` 只为本地单次脚本进程接受自签证书。脚本检查后台 SIWE、用户签名写入、RPC 代理和读接口，失败后继续运行后续独立分组，最后汇总检查结果。

## 条款正文与后台演练

`content/terms/v1.zh.md` 与 `content/terms/v1.en.md` 是条款正文。版本取中文文件名的 `.zh.md` 前缀。分别移除两份正文开头的 UTF-8 BOM，将换行统一为 LF，做 Unicode NFC 规范化并去掉首尾空白。对 `JSON.stringify([中文正文, 英文正文])` 的 UTF-8 字节计算 Keccak-256。发布正文变更时同步更新文件版本，同一版本的签名覆盖中英两份正文。

`/[locale]/admin` 使用本站发出的 ERC-4361 消息登录。本地通过 HTTPS 访问后，可用 `E2E_BASE_URL`、`E2E_ADMIN_PRIVATE_KEY`、`E2E_RPC_URL` 和 `E2E_SHOT_DIR` 运行 `pnpm --filter web exec playwright test admin.manual.spec.ts`，依次截取题库、判定、终裁、告警和偿付面板。只有显式设置 `E2E_ADMIN_WRITE=1` 才会创建一条供检查的演练草稿。

## 调度与数据新鲜度

| 名称 | UTC 周期 | GET 目标 | 启用范围 |
| --- | --- | --- | --- |
| `tick` | 每 15 分钟 | `/api/cron/tick` | Production |
| `tick-staging` | 每 30 分钟 | `/api/cron/tick?lane=staging` | `staging` Preview |

Hobby 的触发抖动窗口为 15 分钟。按 31 天估算两条调度共 4464 次，团队每计费周期有 5000 次额度，手动执行和团队其他调度也计入。列表与历史通常在发布约 30 分钟、演练约 45 分钟内追上链头，实际还受索引积压、函数耗时、缓存和 RPC 影响。用 `/api/status` 的 `indexedBlock`、`headBlock`、`indexLagSeconds`、`lastSuccessfulScheduleAt` 判断当前水位。 [Vercel Schedules 限额](https://vercel.com/docs/schedules/limits)

路径调度通过 `Authorization: Bearer <CRON_SECRET>` 鉴权。Production 收到 `lane=staging`、Preview 收到其他 lane 或缺少 lane 时，直接返回空的 204。正确 lane 还要通过鉴权和分支检查。调度依次处理索引及回执队列、开市和结算及判定审计、监控、Blitz 归档与结算、周 XP。该路由最大执行时长为 300 秒。遇到 202 时说明整轮调度租约被占用，遇到 503 时检查失败阶段。 [Vercel 路径调度鉴权](https://vercel.com/docs/schedules/handle-runs#path-targets)

索引步骤遇到索引租约占用时，在预算内等待并重试。等待结束仍未取得租约时，该步骤记为跳过，后续步骤继续。除租约占用外，其余步骤均成功就更新 `lastSuccessfulScheduleAt`。索引水位和索引延迟单独反映数据新鲜度。节点拒绝日志跨度时，索引器从当前水位缩小跨度重试。服务端错误以单行 JSON 写入运行日志，成功调度另记录各步骤耗时与本轮推进区块数。

交易确认后将哈希提交给 `POST /api/index/receipt`。200 返回已索引区块，刷新支持 `minBlock` 的查询时带上该值。202 表示入队，通过 `GET /api/index/receipt/<hash>` 查询，变为 `indexed` 后刷新。价格、余额、实时持仓和授权额度以链上查询为准，客户端可经 `/api/rpc` 读链。代理支持四种区块标签 `latest`、`pending`、`safe`、`finalized`，也接受链头及其之前 1000 块内的十六进制区块号。`eth_call` 的 `data` 和 `input` 各限 8 KiB。

## 运营与告警

1. **开市。** 使用白名单 EOA 按 SIWE 流程登录，向 `POST /api/admin/questions` 录入题目。核对链上标题唯一、中英标题、2 至 32 个结果、开盘和截止时间、判定依据、统一且为 tick 整数倍的种子 OT 及 USDC 支出上限。设为 `scheduled` 后，下一轮调度在开市提前量内精确授权并创建市场。用题库记录和链上回执核对 `questionId`、市场地址与交易哈希。余额告警时检查原生 Gas 和 ERC-20 USDC，再处理待开市题目。
2. **判定。** 市场截止后，向 `POST /api/admin/resolutions/preview` 提交题目、获胜结果和证据 URI，核对预览快照。确认后向 `POST /api/admin/resolutions` 发送 `{input, confirmation}`，服务会立即提交交易并短暂等待回执。确认时立即记录并返回争议窗口截止时间，等待超时则返回 `pending`。改判或撤销同样先重新预览，核对剩余改判次数与争议截止。
3. **终裁。** 争议窗口结束后，调用 `GET /api/admin/finalisations` 获取 Safe 批次。每笔先以 Safe 地址模拟，成功的市场最多十个。核对每个题目和证据、Safe 地址、nonce、`safeTxHash`，以及 MultiSendCallOnly v1.4.1 目标地址。用导出的 `contracts/script/safe-exec.sh --operation delegatecall` 命令，保留 `--expect-safe-nonce` 和 `--expect-safe-tx-hash`，在本机先追加 `--dry-run` 检查，再由两名 owner 签名并由有 Gas 的执行者执行。nonce 或市场集合变化时用 `?previousSafeTxHash=<旧哈希>` 重新导出和签名。最终核对同一哈希的 `ExecutionSuccess` 与所有市场的 `Finalise` 日志。 [Safe 脚本与管理员移交](../../contracts/README.md#safe-接受-arc-发布版管理员移交)
4. **超时结算。** 市场截止满 7 天、当前未判定，且撤销判定后的争议窗口也已结束时，调度用热钱包发送 `settleTimeout`。检查回执里的 `TimeoutSettled`、`Finalise` 和市场状态。若仍等待，依次核对链上时间、索引游标、钱包资金、待确认交易及调度告警。
5. **告警。** 查询 `GET /api/admin/alerts`，按类型和对象查看详情和合并次数。监控还会按索引游标区块核对未结清市场的 `USDC 余额 − totalMarketCap = 外部转入 − 清扫`，差额告警包含市场和区块，RPC 失败按未知状态排查。升级、角色变更和异常改判应核对链上交易及 Safe 批准记录。心跳异常时检查 `/api/status`、Vercel Schedules 执行记录、函数日志、RPC 与 Neon。待确认交易先核对业务键、nonce 和回执。出现 `superseded_external` 时人工核查钱包的库外交易与相关业务，发送器可继续使用后续 nonce。处理后调用 `POST /api/admin/alerts/<id>/acknowledge` 留审计，同一告警复发时会重新列为未确认。

### 热钱包失陷

1. 立即停用受影响环境的调度，暂停后台运营写入并撤下失陷密钥。调度停用只暂停定时工作，链上权限由 Safe 撤销。
2. 由该环境的 Adaptor 管理员撤销失陷地址的 `CREATOR_ROLE` 和 `RESOLVER_ROLE`。核查全部异常开市、判定、撤销、授权和未确认交易。在 24 小时争议窗口内，由持有 `FINALISER_ROLE` 的 Safe 对受影响题目执行 `emergencyResolve`，附证据并重新开始争议窗口。需要时由 `GUARDIAN_ROLE` 暂停交易和领奖。
3. 生成独立替代钱包，仅授予 `CREATOR_ROLE`、`RESOLVER_ROLE`，补足所需 Gas 和种子资金，并在正确 Vercel 环境轮换 `HOT_WALLET_PRIVATE_KEY` 后重新部署。核对链上角色、告警和待确认交易，再恢复调度及正常终裁。解除暂停须由 `UNPAUSER_ROLE` 执行。 [合约应急手册](../../contracts/README.md#应急手册判定热钱包失陷)

## Neon 用量观察

在 `staging` 启用 30 分钟调度后连续观察一周，记录 Neon Usage 的计算时、存储、数据传输和自动挂起情况。对照 Vercel 执行次数和耗时，区分冷启动、索引回补、读流量与备份对计算实例的影响。按一周用量外推计费周期。接近 Free 配额时先停用空闲的演练调度，排查高频读请求及 CDN 命中，再调整演练频率。

## 备份与恢复

[备份工作流](../../.github/workflows/backup.yml) 每周一 03:23 UTC 执行，也可在默认分支手动触发。使用与生产服务器同主版本的 `pg_dump` 生成数据 SQL，覆盖 `question_bank`、`invite_code`、`invitation`、`terms_consent`、`audit_log`、`rule_version`、`xp_week_snapshot`、`xp_week_result`、`alert`、`pending_tx`、`transaction_attempt` 及其相关序列。发送记录保留原始签名交易、哈希、费用、nonce、发送时间和完整替换关系。专用角色需要数据库 `CONNECT`、`public` schema 的 `USAGE`、这十一张表的 `SELECT`，以及 `alert_id_seq` 和 `audit_log_id_seq` 的 `SELECT`。工作流用固定 SHA-256 校验官方 age v1.4.0 发布包，SQL 直接流入加密进程。仅上传 `.sql.age`，保留 90 天。`admin_session` 和临时运行状态无需恢复。

恢复需使用来自可信工作流的制品、Node.js、age ≥ 1.3、与备份兼容的 `psql`，以及本机 `~/.kismet/backup.key`。每次 schema 变更后，将最近一次备份导入一个独立的空 Neon 分支数据库演练。先在 Neon 控制台核对目标主机、分支和库名，再通过本机的秘密管理器注入 `RESTORE_DATABASE_URL`，并将 `RESTORE_PRODUCTION_HOST` 设置为**当前**生产库直连主机名。保管私钥时使用文件权限 0600。从仓库根目录运行：

```bash
DATABASE_URL="$RESTORE_DATABASE_URL" pnpm --filter web exec drizzle-kit migrate
bash scripts/restore-backup.sh /path/to/kismet-production.sql.age
```

脚本先完整解密，再在同一数据库事务内锁定并检查目标表为空，然后导入。备份记录来源端点，脚本会拒绝来源端点和当前生产主机，并识别 Neon 直连与连接池主机别名。只有明确批准的生产灾难恢复才可加 `--confirm-production`，且仍须使用已迁移的空目标库。上线前核对十一张表的记录数、邀请和 XP 外键、运营交易替换链、代表性题目和条款记录、告警确认状态及两个自增序列。恢复库须与在线演练库隔离。

索引从部署记录的 `startBlock` 增量回补，直至游标追上链头。已有原始事件和游标时可用 `pnpm --filter web reindex` 重放派生数据。启用热钱包前核对恢复后的 `pending_tx`、`transaction_attempt` 与链上交易和 nonce。恢复早期未覆盖发送记录的制品时，须从原库核对并补齐发送记录后再启用热钱包。

## 部署步骤

1. 在仓库根目录关联 `arcpredict/kismet`，确认 GitHub 已授权 Vercel，项目根目录为 `apps/web`，启用 Fluid Compute，区域为 `sin1`，Node 为 26.x。允许构建访问根目录之外的工作区包。`vercel.json` 使用 `pnpm --filter web... build` 先编译共享包再构建 Next.js。核对 Production Neon 库和 Preview/Development 演练库及迁移记录。 [Vercel Monorepo 构建](https://vercel.com/docs/monorepos/monorepo-faq#can-i-share-source-files-between-projects-are-shared-packages-supported)

   ```bash
   vercel link --scope arcpredict --project kismet
   vercel git connect
   vercel env list --environment production
   vercel env list --environment preview --git-branch staging
   ```

2. 演练合约的管理员为独立演练热钱包授予 `CREATOR_ROLE`、`RESOLVER_ROLE`，撤销发布热钱包在演练 Adaptor 的对应角色，并在演练 Badge 上执行 `setSigner`。使用分支限定配置演练签名和调度凭据。按上表配置后台 URI 与运营 EOA。变量更新后重新部署对应分支。

   ```bash
   vercel env add CRON_SECRET --environment preview --git-branch staging --sensitive
   vercel env add HOT_WALLET_PRIVATE_KEY --environment preview --git-branch staging --sensitive
   vercel env add BADGE_SIGNER_PRIVATE_KEY --environment preview --git-branch staging --sensitive
   vercel env add ADMIN_SIWE_URI --environment preview --git-branch staging
   vercel env add ADMIN_ALLOWED_ADDRESSES --environment preview --git-branch staging
   ```

3. Production 和 `staging` 部署就绪后，检查静态调度状态。新调度在 Production 默认启用，在 Preview 默认停用。保持 `tick` 与 `tick-staging` 名称稳定，配置如下。

   ```bash
   vercel schedules disable tick-staging
   vercel schedules disable tick --git-branch staging
   vercel schedules enable tick-staging --git-branch staging
   vercel schedules list
   vercel schedules list --git-branch staging
   ```

4. 在演练分支验证开市、交易、判定、Safe 终裁、超时结算和索引回补。完成一周 Neon 用量观察，核对 Safe 已接受 Controller、Router、Adaptor、Badge 的四项管理员移交后，再配置 Production 后台和发布热钱包并重新部署。确认生产 `tick` 成功及 `/api/status` 心跳更新，观察一周。

   ```bash
   vercel env add ADMIN_SIWE_URI --environment production
   vercel env add ADMIN_ALLOWED_ADDRESSES --environment production
   vercel env add HOT_WALLET_PRIVATE_KEY --environment production --sensitive
   ```

5. 设置 GitHub 仓库 Secret 和心跳 URL，确认已存放 `BACKUP_AGE_RECIPIENT`，在工作流进入默认分支后手动验收一次加密制品。

   ```bash
   gh secret set BACKUP_DATABASE_URL
   gh variable set PRODUCTION_STATUS_URL --body 'https://<生产域名>/api/status'
   gh workflow run backup.yml
   ```

[Vercel 环境变量 CLI](https://vercel.com/docs/cli/env) · [Vercel 调度 CLI](https://vercel.com/docs/cli/schedules)

## 后续改进

本地 Next.js 16.5.0 构建将 `/api/cron/tick` 列为动态路由（`ƒ`）。`.next/app-path-routes-manifest.json` 将 `/api/cron/tick/route` 映射为 `/api/cron/tick`，`.next/server/app-paths-manifest.json` 指向 `app/api/cron/tick/route.js`。`.next/server/functions-config-manifest.json` 为该路由记录 `maxDuration: 300`。迁移到私有 function 目标前，请在安全环境实测 Vercel 构建产物 `.vercel/output/functions/` 中的真实函数标识和触发器绑定，并验证两个 lane 的隔离。 [Vercel function 目标配置](https://vercel.com/docs/schedules/configuration#function-identifiers)
