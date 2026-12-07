## 1. Monorepo 与 SDK

- [ ] 1.1 根目录 pnpm workspace、TypeScript、ESLint、Vitest 配置；`apps/web`（Next.js 16 App Router）与 `packages/kismet-sdk` 骨架；Node 版本与 Vercel 一致
- [ ] 1.2 kismet-sdk：Arc 测试网链配置；从 `contracts/deployments/5042002.json` 与 `contracts/abi/` 生成类型化地址与 ABI 的构建脚本；金额（6/18 位）、时间、位掩码工具；单元测试
- [ ] 1.3 kismet-sdk：交易发送器（nonce 检查、显式 EIP-1559 费用、瞬时错误分类重试、按哈希/nonce 恢复不重复广播、发送记录回调）；使用本地 anvil 与故障注入的测试

## 2. 数据库

- [ ] 2.1 Drizzle schema：索引进度、原始事件、市场、结果、成交、持仓、价格点、判定历史、争议、领奖、徽章、题库、pending_tx、告警、XP 周结果、邀请、规则版本、后台会话；迁移脚本
- [ ] 2.2 数据库客户端惰性初始化；PGlite 测试夹具
- [ ] 2.3 主持人经 Vercel Marketplace 开通 Neon 并执行迁移（需要网络与用户 Vercel 账户）

## 3. 索引器（chain-indexer）

- [ ] 3.1 分段 `eth_getLogs`、进度事务、首次从 startBlock 开始、advisory lock
- [ ] 3.2 事件解码与派生：市场、成交（KismetBuy/KismetSell 用户地址）、持仓（ERC-6909 转账/铸造/销毁/领奖）、价格点、判定历史、争议、领奖、徽章
- [ ] 3.3 RPC 瞬时错误重试与告警、索引延迟记录
- [ ] 3.4 测试：幂等重放、中断续传、Router 事件用户地址、OT 转账、延迟告警；anvil 集成测试（本地部署合约 + MockUSDC，跑一轮开市/交易/判定/终裁/领奖后核对派生数据）

## 4. 运营服务（market-operations）

- [ ] 4.1 题库 CRUD API（标题唯一与链上 titleUsed 校验、2~32 结果、中英文案、种子参数）
- [ ] 4.2 开市任务：提前量内授权 USDC + createMarket、解析回执写回、余额不足告警
- [ ] 4.3 判定提交 API：选择结果与依据、热钱包 resolve、改判/撤销二次确认与次数限制
- [ ] 4.4 Safe 终裁交易准备：safeTxHash 与 calldata 生成、导出、状态跟踪（服务端无 owner 私钥）
- [ ] 4.5 后台鉴权：白名单 + SIWE 风格登录、会话、写操作鉴权
- [ ] 4.6 测试：开市、余额不足、判定、改判上限、终裁交易数据与 safe-exec.sh 一致、非白名单拒绝

## 5. 偿付与运营监控（solvency-monitoring）

- [ ] 5.1 偿付不变量检查（逐市场 balance ≥ totalMarketCap）
- [ ] 5.2 运营健康检查：热钱包余额、待确认交易、索引延迟、改判/撤销/应急改判、名单外角色、签名者变更
- [ ] 5.3 告警表、合并与冷却、可选 Telegram 推送（失败不影响入库）
- [ ] 5.4 测试：每类告警的触发与合并

## 6. 积分引擎（points-engine）

- [ ] 6.1 周窗口与幂等结算、规则版本
- [ ] 6.2 净交易量、单市场周封顶、10 分钟往返抵消、持有至结算加权、系统地址排除
- [ ] 6.3 邀请码与邀请加成（首次有效 XP 后生效、防自邀与重复邀请）
- [ ] 6.4 测试：规格中的全部场景与边界

## 7. 徽章签发（badge-issuance）

- [ ] 7.1 资格规则（默认：至少 1 笔交易）、系统地址排除
- [ ] 7.2 EIP-712 签名签发（钱包签名证明控制地址、有效期、已领取不签发）
- [ ] 7.3 测试：签名可被 KismetBadge（anvil 部署）成功验证；冒用与已领取被拒

## 8. 读 API（read-api）

- [ ] 8.1 市场列表/详情/价格历史/最近成交
- [ ] 8.2 用户持仓/可领奖/成交历史/XP/邀请/徽章状态
- [ ] 8.3 系统状态接口；缓存头；参数校验（400/404）
- [ ] 8.4 测试：接口契约与边界

## 9. 部署与上线

- [ ] 9.1 Vercel 项目关联与配置（vercel.ts、Schedules、函数时长）；环境变量清单（敏感变量标注）
- [ ] 9.2 Preview 部署，连接 Arc 测试网与 Neon，验证索引器从 startBlock 回补、读 API 返回演练市场数据
- [ ] 9.3 Production 部署与运行一周观察；Custom Metrics 与告警验证

## 10. 收尾

- [ ] 10.1 文档：`apps/web/README.md`（架构、环境变量、运维手册、告警处置）
- [ ] 10.2 规范与实现逐场景核对
