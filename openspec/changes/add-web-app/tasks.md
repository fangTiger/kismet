## 0. 前置验证（Preview 开放前完成）

- [ ] 0.1 主持人：用户提供 Circle Developer Console 的 App ID、API Key（后续启用邮箱 OTP 与社交登录时配置 SMTP 与 OAuth）与 WalletConnect/Reown projectId
- [ ] 0.2 Circle 最小可行验证（wallet-access 规范第一条全部项目），写 `apps/web/docs/circle-wallet-findings.md`。本机探针与清单已就绪，真实 Circle 结果待主持人录入
- [ ] 0.3 WalletConnect 移动钱包对 Arc 测试网自定义链（eip155:5042002）的实测记录

## 1. 前端基础

- [x] 1.1 Tailwind + shadcn/ui、布局、导航、移动端优先响应式
- [x] 1.2 next-intl 中英双语与文案校验（禁止"赌/博彩/运气"用语）
- [x] 1.3 数据层：TanStack Query、读 API 客户端（使用 add-offchain-services 导出的类型/OpenAPI）、服务端 RPC 代理客户端、数据新鲜度提示

## 2. 市场浏览（market-browsing）

- [x] 2.1 市场列表：状态（含未开盘）、筛选、排序、分页、隐含概率与价格卡片
- [x] 2.2 市场详情：链上直读价格与供应、价格曲线、奖池、规则、判定与依据、窗口倒计时、终裁/超时状态、合约链接
- [x] 2.3 测试：未登录浏览、未开盘与已截止禁用交易、隐含概率口径、滞后提示

## 3. 外部钱包与交易（trading-ui、wallet-access 外部钱包）

- [x] 3.1 wagmi + RainbowKit、Arc 自定义链、错误网络切换
- [x] 3.2 报价（与 buyWithCollateral 同口径、tick 取整）、费用与价格影响、滑点
- [x] 3.3 限额校验（预计实付、剩余额度）与提示
- [x] 3.4 统一交易执行器（外部钱包实现）：按需授权、买入、卖出、状态机、业务幂等键、错误映射、回执入库
- [x] 3.5 测试：报价与链上一致、超限禁用、滑点失败、重复点击不重复发送、无静默签名

第 3 组已增加本地 Anvil 报价对拍、Playwright 注入钱包夹具与手动买卖规格。真实 Arc 演练由主持人另行执行。

## 4. Circle 用户控制钱包（wallet-access）

- [x] 4.1 服务端路由：PIN 用户、设备会话与恢复、userToken、钱包初始化（EOA、ARC-TESTNET）、合约执行挑战（白名单合约与方法、绑定会话钱包）
- [x] 4.2 前端 Web SDK：PIN 初始化与恢复、挑战执行、异步状态轮询；统一执行器的 Circle 实现
- [x] 4.3 延迟登录与操作恢复；新用户注资引导
- [x] 4.4.1 本地测试覆盖 mock Circle HTTP、设备会话和恢复、挑战白名单、执行器状态、登录与恢复码确认。
- [ ] 4.4.2 Preview 连接真实 Circle，按清单手动复核 PIN、注资、费用、签名与交易结果。

## 5. 我的、排行榜与徽章（portfolio-and-rewards）

- [x] 5.1 持仓（链上读取）与估值、可领奖、逐结果授权 + claimAllSimple、落败 OT 标注、超时市场多次授权引导
- [x] 5.2 成交历史
- [x] 5.3 XP（当前周预估标注）、规则版本、邀请链接生成与被邀请人签名绑定（409 索引滞后时自动退避重试）、排行榜
- [x] 5.4 徽章资格、签名获取与链上领取
- [x] 5.5 测试：正常领奖、超时领奖、邀请绑定（有交易记录被拒）、徽章领取

第 5 组通过本地 Anvil 及中英文生产首屏验收。已新增 `e2e/portfolio.manual.spec.ts`，真实 Arc 演练待提供钱包与 RPC 后运行。

## 6. 运营后台（admin-console）

- [x] 6.1 ERC-4361 登录与无权限页
- [x] 6.2 题库管理与开市状态
- [x] 6.3 即时判定（二次确认）、待终裁 Safe MultiSend 交易数据与命令模板
- [x] 6.4 告警与偿付面板
- [x] 6.5 测试：非白名单拒绝、判定流程

## 7. 合规（compliance-and-i18n）

- [x] 7.1 `proxy.ts` 地区拦截（页面、用户写接口、Circle 路由）与说明页
- [x] 7.2 风险提示、用户条款页、首次交易签名同意并记录（条款版本）

## 8. 端到端测试

- [x] 8.1 Playwright 主流程：本地 anvil + 本地链下服务 + 注入钱包：浏览 → 买入 → 卖出 → 后台判定 → 模拟 Safe 终裁 → 领奖
- [x] 8.2 移动端视口与双语快照检查

## 9. 上线与验收

- [ ] 9.1 Preview（演练部署、演练热钱包、Circle 测试凭据）联调：外部钱包与 Circle 钱包各完成一轮交易、条款签名、邀请绑定与领奖
- [ ] 9.2 Production 部署；验收指标埋点（钱包数、独立用户、注资耗时、注资后首笔交易耗时、次周回访）

## 10. 收尾

- [x] 10.1 文档：前端架构、环境变量、Circle 与 WalletConnect 配置
- [x] 10.2 规范与实现逐场景核对
