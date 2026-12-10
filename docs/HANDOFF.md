# Kismet 交接文档（2026-12-08 换电脑，2026-12-10 更新）

Kismet：Arc 测试网（chainId 5042002）上对标 42.space 的"信息市场"。仓库 `git@github.com:fangTiger/kismet.git`。规范先行（OpenSpec），开发流程为"Claude Code 主持 + Codex（exec 模式）开发 + 审查后提交"，重大决策需 Claude 顾问与 Codex 评审三方一致。

## 1. 新电脑环境准备

1. 工具：Node 22+（项目在 Node 25/26 下验证）、pnpm 9+、Foundry（forge/cast/anvil）、PostgreSQL（`initdb`/`pg_ctl`，端到端测试用）、`age`、`jq`、`gh`、Vercel CLI、OpenSpec CLI、Codex CLI。
2. 克隆与依赖：
   ```bash
   git clone git@github.com:fangTiger/kismet.git && cd kismet
   git submodule update --init --recursive     # contracts/lib 依赖
   pnpm install
   npx playwright install chromium             # 端到端测试与截图
   ```
3. **机密文件**（不在 GitHub 上）：旧电脑运行 `scripts/pack-secrets.sh` 生成加密包（口令自己输入），通过 AirDrop / U 盘拷贝，新电脑在仓库根目录运行 `scripts/unpack-secrets.sh <加密包>`。恢复的文件：
   - `contracts/.env`：全部测试网私钥（部署者、发布/演练热钱包、徽章签名者、Safe 三个 owner、演练交易者、Blitz 签名者与 Guardian 等）；
   - `apps/web/.env.local`：本地运行配置（演练部署、CRON_SECRET、热钱包、徽章签名者、Circle API Key 与 App ID、WalletConnect projectId、后台白名单等）；
   - `apps/web/.env.development.local` / `.env.production.local`：Neon 连接串（也可用 `vercel env pull` 重新拉取）；
   - `apps/web/.env.e2e.local`：本地端到端测试的管理员/用户测试密钥与 CRON_SECRET；
   - `~/.kismet/backup.key`：数据库加密备份的 age 私钥。
4. 登录：`vercel login`（账号已关联团队 arcpredict，项目 `kismet`）、`gh auth login`、`codex login`。在仓库根目录 `vercel link` 选择现有项目 `kismet`。
5. 本地 HTTPS 自签证书（后台 SIWE 需要 HTTPS）：
   ```bash
   mkdir -p ~/.kismet/certs && openssl req -x509 -newkey rsa:2048 -nodes \
     -keyout ~/.kismet/certs/localhost-key.pem -out ~/.kismet/certs/localhost.pem \
     -days 365 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
   cd apps/web && pnpm exec next dev --experimental-https \
     --experimental-https-key ~/.kismet/certs/localhost-key.pem \
     --experimental-https-cert ~/.kismet/certs/localhost.pem -H localhost -p 3001
   ```
   打开 https://localhost:3001/zh（浏览器提示证书不受信任时选择继续）。本地没有定时调度，需要手动触发索引：`curl -sk -H "Authorization: Bearer $CRON_SECRET" https://localhost:3001/api/cron/tick`。
6. 验证：`pnpm -r typecheck && pnpm -r test && pnpm test:integration`；`cd contracts && forge test --offline`；`pnpm --filter web test:e2e`（anvil + 临时 Postgres 全流程）。

## 2. 当前状态

| 模块 | 状态 |
|---|---|
| 市场合约（add-market-contracts） | 发布版与演练版已部署 Arc 测试网，12 个合约源码已验证；**2026-12-08 Safe 2/3 已接受全部 DEFAULT_ADMIN 移交并通过严格核对（9.6）**。剩 9.7 超时市场演练 |
| 链下服务（add-offchain-services） | 本地连真实 Arc + Neon 全流程验证通过（索引、开市、判定、Safe 终裁、领奖、徽章、XP、监控）；未部署 Vercel（用户要求先本地） |
| 前端（add-web-app） | 完成：市场浏览、外部钱包交易、我的/领奖/邀请/徽章、运营后台、合规与条款、端到端测试、Circle 用户控制钱包首期（PIN 流程） |
| 改版（redesign-web-ui） | 对标 42 的蓝色深色交易终端风格，全宽外壳、去卡片化、新手教程 |
| A 积分榜与社交（add-xp-social） | 完成：XP 总榜/周榜、聚光卡、分享卡片（OG）、交易盈亏、市场图片 |
| B 批量上新（add-market-ops-tools） | 完成：题目模板、CSV/JSON 批量建题、批量操作、图片上传（Blob 待配置） |
| C Blitz（add-blitz-rounds） | `KismetBlitz` 已部署 Arc 测试网 `0x7e9B06120D29ca75ABC99D0d451F69d7C37f3479`。**2.x 价格归档与签名服务（92a6798）、3.x 索引/对账/XP/Circle 意图（dd90e58）已完成**，均在 Arc 测试网 + Neon 真实验证（第 1142 轮无对手盘退款、第 1146 轮 SOL 胜派彩 2.952 USDC，对账一致，XP 正确）。剩 4.x `/blitz` 页面、5.2 链上演练 |
| D AI 代理与 NFT 通行证 | 未开始。42 调研见 `docs/plans/2026-12-09-42-agentic-research.md`；Claude 顾问与 Codex 建议先做免费 Agent 竞技场，再开放外部 Agent 接入（API/SDK/MCP，用户逐笔确认），付费可转让通行证推迟到主网决策；经济设计需用户确认 |
| 2026-12-09 真实流程演练 | 演练部署上从建题、开市、交易、判定、60 秒争议窗口、Safe 2/3 终裁到领奖全流程跑通（市场 `0xe42231969ab9d25476057ccd7901c0e23d4aa206`） |

## 3. 待办（按时间）

1. **2026-12-14 11:05:27 CST 之后**：在 `contracts/` 运行 `script/arc-drill.sh 3`（参数见 `contracts/README.md` 的"完成超时市场阶段 3"）完成超时结算与领奖 → 勾选 add-market-contracts 9.7、10.3 → 归档该 OpenSpec 变更。
2. **等待用户决定（2026-12-10 暂停时的待议事项）**：
   - **界面升级**：用户反馈"不够 Web3、不够炫酷"，要求参考 42 界面。42.space 在本机地区受限无法访问，需用户提供截图（首页、市场详情、Blitz/Agent 页），或同意由主持人先出几版"蓝色深色交易终端"设计稿供挑选。Blitz 4.x `/blitz` 页面建议与界面升级一起做。
   - **Blitz 5.2 链上演练**：需用 Safe 2/3 轮换签名者再换回、Guardian 暂停再由 Safe 恢复，期间 Blitz 短暂停止收注，**须先征得用户同意**。
   - **Blitz XP 周上限**：主持人默认 500 XP/周（规则 `xp-v2-blitz`，可通过 `XP_RULES` 调整），用户尚未另定。
   - **路线 D**：竞技场方案需提案 + 三方评审。
3. 部署到 Vercel（用户确认后）：GitHub 登录关联（`vercel git connect`）、staging 分支变量、调度启停、备份工作流（详见 `apps/web/README.md`）。新增必配：`BLITZ_SIGNER_PRIVATE_KEY`（独立密钥，只配给连权威数据库的环境），线上库执行迁移 `0005_blitz`、`0006_blitz_index_xp_receipts`（Neon 开发库已应用）。
4. Circle 钱包真实 PIN 流程需用户在浏览器实测（`apps/web/docs/circle-wallet-findings.md`）。Google 登录配置步骤见 `apps/web/docs/circle-setup.md`（暂不启用）。
5. 杂项：仓库根 `pnpm lint` 有 15 处旧文件既有报错（e2e/scripts/测试文件，与功能无关），可单独清理；用户侧待办 `brew install age`、可选 `gh auth login`、`vercel link`。
6. 主网前必做：合约审计；Blitz 换第三方预言机（Pyth Pro 优先）并做合规评估；Safe owner 换成用户自己的地址；轮换曾在对话中出现的 Circle API Key。

## 4. 关键地址（Arc 测试网）

- Safe 2/3：`0x2AcC8647eD5a741dF252B6A7FBA644bBe93e7Cbf`（owner 私钥在 `contracts/.env`）
- 发布版 Controller `0xc35222B43B7b305C877E317119B544fE27aEd095`、Router `0x852A285f6BFb3F615Cfa83C49b835c34bb4A11eF`、Adaptor `0xA93b6876824D3641Cfc1D01cEe941B71CD11a0E5`、Badge `0x30c9cDde0C9244DC868f2F163eAde30EB839Ce31`
- 演练版地址见 `contracts/deployments/5042002.drill.json`；Blitz 见 `contracts/deployments/5042002.blitz.json`
- 用户本人管理钱包（后台白名单）：`0xb7394E865eB6f22dF7aA199E59887e8aac0947a2`

## 5. 经验与坑（摘要）

- Arc 公共 RPC：偶发 `-32601` / 查不到交易 / 限流；`eth_getLogs` 跨度上限 10000 块；脚本均带重试。EIP-1559 需显式小费（1 gwei）。
- Foundry：USDC 预编译在 forge 模拟中不可用（涉及 USDC 的交易用 `cast send`）；`vm.rpc` 返回 ABI 而非 JSON。
- Next 16：不得使用 `serverExternalPackages`（会导致 SSR 第二份 React，全站 500），`@coinbase/cdp-sdk` 用占位模块替换；Hook 文件必须 `'use client'`；验收必须检查 `next start` 下各页面首屏 200。
- 停本地开发服务器用端口查 PID（`lsof -ti tcp:3001`），不要 `pkill -f "next dev"`（会误杀 Codex 进程）。
- 真实流程：建题后必须在 opensAt **之前**触发 tick 开市，否则题目被标记 failed；Safe 终裁执行者设 `SAFE_EXECUTOR_PRIVATE_KEY=$SAFE_OWNER_1_PRIVATE_KEY`。Blitz 下注若遇 `-32601`，先查 `positionInfo` 再补发；本地手动结算可 curl `/api/cron/tick`（带 `CRON_SECRET`）。
- 新电脑：Foundry 先联网 `forge build --use 0.8.30`；Playwright 用 `pnpm --filter web exec playwright install chromium`；本机 npm 代理配置笔误 `htp:` 导致 npm 报 EINVALIDPROXY（pnpm/curl 不受影响）。
- Codex 调用：`codex exec --skip-git-repo-check -s workspace-write -C <repo> -o <绝对路径> "<任务>" < /dev/null`；沙箱无网络，依赖由主持人安装。

## 6. Claude Code 记忆

旧电脑上的 Claude Code 项目记忆已复制到 `docs/handoff/claude-memory/`。新电脑上可让 Claude Code 读取该目录恢复上下文（或复制到 `~/.claude/projects/<项目路径编码>/memory/`）。
