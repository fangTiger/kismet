# Kismet 交接文档（2026-12-08，换电脑继续开发）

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
| C Blitz（add-blitz-rounds） | 设计 v2 三方共识；`KismetBlitz` 合约经 Claude 顾问 + Codex 双审计修复，**已部署 Arc 测试网 `0x7e9B06120D29ca75ABC99D0d451F69d7C37f3479`**（清单 `contracts/deployments/5042002.blitz.json`）。待做：链下价格归档与签名服务、索引与 XP、`/blitz` 页面、链上演练（tasks 2.x、3.x、4.x、5.2） |
| D AI 代理与 NFT 通行证 | 未开始；付费 NFT 经济设计需与用户确认 |

## 3. 待办（按时间）

1. **2026-12-14 11:05:27 CST 之后**：在 `contracts/` 运行 `script/arc-drill.sh 3`（参数见 `contracts/README.md` 的"完成超时市场阶段 3"）完成超时结算与领奖 → 勾选 add-market-contracts 9.7、10.3 → 归档该 OpenSpec 变更。
2. Blitz 第二批：链下价格归档（Coinbase/Kraken 分钟线，每 15 分钟调度）与签名服务（`BLITZ_SIGNER_PRIVATE_KEY`，EIP-712 向量见 `packages/kismet-sdk/test/fixtures/blitz-eip712.json`）、索引与 XP 防刷、`/blitz` 页面，然后链上演练（5.2）。
3. 部署到 Vercel（用户确认后）：GitHub 登录关联（`vercel git connect`）、staging 分支变量、调度启停、备份工作流（详见 `apps/web/README.md`）。
4. Circle 钱包真实 PIN 流程需用户在浏览器实测（`apps/web/docs/circle-wallet-findings.md`）。Google 登录配置步骤见 `apps/web/docs/circle-setup.md`（暂不启用）。
5. 主网前必做：合约审计；Blitz 换第三方预言机（Pyth Pro 优先）并做合规评估；Safe owner 换成用户自己的地址；轮换曾在对话中出现的 Circle API Key。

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
- Codex 调用：`codex exec --skip-git-repo-check -s workspace-write -C <repo> -o <绝对路径> "<任务>" < /dev/null`；沙箱无网络，依赖由主持人安装。

## 6. Claude Code 记忆

旧电脑上的 Claude Code 项目记忆已复制到 `docs/handoff/claude-memory/`。新电脑上可让 Claude Code 读取该目录恢复上下文（或复制到 `~/.claude/projects/<项目路径编码>/memory/`）。
