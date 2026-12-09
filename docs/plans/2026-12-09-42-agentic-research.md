# 42.space AI Agent 调研报告

截至 **2026 年 12 月 9 日**，42 官方确认 Agentic Pass 在 BNB Chain 首发，每张 **200 USDT**，Codex、Claude、Grok 各 2,000 张，12 月 3 日宣布 6,000 张售罄。  
铸造款成为对应代理的交易本金。持有人获得代理积分和个人交易 **1.7×** 积分加成，资金条款没有赋予持有人提款权或交易分红。  
**120 万 USDT 是按标价计算的发行总额**。实际付费铸造款、赠送份额的资金来源，以及活动结束后的余额去向均未证实。  
首发的 **70% 交易池 / 20% 代理池 / 10% Pass 榜**有官方出处。12 月 8 日上线的 Empower 已将榜单改为按**当周助力积分**排名。  
**Kismet 路线 D 建议先做免费代理竞技场**，用统一测试预算、公开决策和可核对的战绩验证用户兴趣，再开放由用户逐笔确认的外部 Agent 接入。 [42 首发长文（官方内容，镜像）](https://www.teapawt.net/42space/article/2123295296218354089) · [售罄公告（官方内容，镜像）](https://teapawt.org/42space/status/2128284511536558239) · [Empower 新规（官方内容，镜像）](https://www.teapawt.net/42space/article/2130177632335704223)

## 1. Agentic Pass 与 Agentic Mining 的机制

| 项目 | 核实结果 |
|---|---|
| **发行与选择** | **官方确认。** 11 月 19 日 06:00 UTC 开售。铸造时选 Codex、Claude 或 Grok，同一钱包可买多张，也可选多个代理。三款权益结构相同，各自关联对应代理的周积分。12 月 3 日 00:00 UTC 为公告关闭时间，当日 00:25 UTC 左右发布售罄公告。 [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) · [关闭时间](https://twiscan.com/en/x/42space/2125824234983448931) · [售罄公告](https://teapawt.org/42space/status/2128284511536558239) |
| **本金、盈亏与期限** | **官方确认。** 每张的 200 USDT 成为对应代理的本金，持有人不能提取，盈亏留在代理侧，持有人无利润分成。**第三方报道**称不退款、利润留在交易资金里继续用。**未证实**用合约锁定的具体方式或期限、活动结束后的余额受益人、NFT 到期或赎回规则。官方只承诺至少提前两周公布最终积分周，最终快照持有人取得 Pass 上的积分。 [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) · [Foresight News 报道转载](https://www.techub.news/articles/fe159d8e-d6c3-4308-9d61-2c8cbbc30c1c) |
| **谁运行、用什么模型** | **官方确认。** 42 组织三方在相同市场、规则和计价货币下运行。官方称三者分别使用 OpenAI、Anthropic、xAI 当时的最新模型，由代理读市场、写脚本并作决定，42 表示团队不干预具体交易。官方承诺活动结束后公开代理自己生成的代码、记忆和脚本。**未证实**具体模型 ID、运行服务和签名人，以及模型厂商是否参与运营。 [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) |
| **风控与资金权限** | **第三方报道。** 每个代理有独立 Safe 2-of-3 多签，按剩余资金和天数每日释放预算，仅与 42 市场合约交互，单笔上限 100 USDT，Creator Market 买入后至少持有一小时，余额短时大幅下跌会暂停。42 官方确认公开钱包，并在页面记录限额变动和暂停原因。**未证实**多签签名人、暂停阈值、限制由合约还是运行程序执行，以及规则当前是否仍相同。 [Foresight News 报道转载](https://www.techub.news/articles/fe159d8e-d6c3-4308-9d61-2c8cbbc30c1c) · [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) |
| **转让与二级市场** | **官方明确提及出售**，称已转入 Pass 的积分随 Pass 保留，最终快照认持有人。**第三方报道**称支持二级转售，若快照时 NFT 由挂单合约托管，周加成或积分可能受影响。**未证实**已上线的交易场所、实际成交、NFT 合约地址或转账限制。本次取得了三个官方公布的**代理钱包**地址，未能独立复核 NFT 合约和成交。 [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) · [Foresight News 报道转载](https://www.techub.news/articles/fe159d8e-d6c3-4308-9d61-2c8cbbc30c1c) |

**积分规则要按日期看。** 首发规则以每周发放积分为分母，70% 给交易用户、20% 进入三个代理的池子、10% 给前 300 张 Pass。代理池按代理当周交易活动和持有至结算的额外权重分配，同一代理名下的 Pass 平分它所得的份额。开售周交易启动前按各款铸造量分。官方首发确认 **56 初始分**，11 月 26 日另公布一次性 **112 分**铸造活动。周快照为周三 23:59 UTC 所在周的最后区块，持有至少一张可得个人交易 1.7×。Binance Wallet 1.3×、Agent ID 1.5×、Pass 1.7× 三档取最高，Mindshare 等社区加成可再叠加。 [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) · [112 分活动](https://twiscan.com/en/x/42space/2125824234983448931) · [官方 Points 文档](https://docs.42.space/getting-started/42-points/42-points)

**12 月 8 日的 Empower 更新推翻了“永久转入旧积分来冲累计榜”的现行解读。** 首发方案允许把已有 42 Points 单向转入 Pass，11 月 24 日内测暂停并宣布退回测试转入的积分。正式上线后，合格交易获得 **Charge**，再用 Charge 为指定 Pass 增加 **Empower Points**。前 300 张仍瓜分每周 10%，但改按**当周**助力分排名，每 15 分钟更新，榜单奖励不滚入下周排名。持 Pass 的合格交易可获 **2× Charge**，这是独立于 **1.7× 42 Points** 的新规则。 [内测暂停公告](https://twiscan.com/en/x/42space) · [Empower 正式规则](https://www.teapawt.net/42space/article/2130177632335704223)

## 2. 外部 Agent 怎么接入

| 入口 | 已核实的能力与鉴权 |
|---|---|
| **Clawby Skill** | Clawby 官方将它定位为可装进 Codex、Claude Code、OpenClaw 等宿主的工具包。42 集成的官方教程展示了 BNB Chain 嵌入式钱包，以及重复交易、单次方向判断、结算领奖和止盈监控等工作流。Clawby API key 用于访问 **Clawby**，其开源研究工具也通过自己的 relay 查询 42 数据。社区教程记录了 42 邮箱一次性验证码或钱包登录流程，**未证实** 42 集成的签名托管实现和独立开发者鉴权协议。42 已宣布首批 5,000 个 Clawby SBT 名额满额。 [Clawby 合作教程](https://teapaw.org/openclawby?cursor=DAAHCgABHXBxmvG__-8LAAIAAAATMjExODI0NzE0MTYwOTI0Mjc0MAgAAwAAAAIAAA) · [Clawby Skills](https://github.com/openclawby/openclawby-skills) · [Clawby 研究工具](https://github.com/openclawby/clawby-prediction) · [社区接入说明](https://xitter.gq/0xdegend?cursor=DAAHCgABHXizSU1___ELAAIAAAATMjEyMjI2MDI4MjE1MjI4MDIzMwgAAwAAAAIAAA) · [SBT 满额公告](https://teapawt.org/42space/status/2128482794104135842) |
| **Binance Agentic Wallet** | **官方确认** 42 内嵌 Binance Wallet，合格交易的积分进入交易钱包，Agent ID 档最高 1.5×。币安的通用接入流程是创建独立 MPC 无私钥钱包、安装官方 Skill、通过 App 或扫码授权会话，并在钱包侧设权限和额度。**第三方报道**称可自动交易 42 Creator Markets 并生成日报。**未证实**对外可调用的 42 专用 Skill 命令、端点、授权范围和接入协议。 [42 合作公告](https://www.teapawt.net/42space/status/2120440635434148164) · [币安安装与授权](https://developers.binance.com/en/docs/products/agentic-wallet/quickstart/install-agentic-wallet) · [币安钱包开发文档](https://developers.binance.com/en/docs/products/agentic-wallet/welcome) · [Foresight News 报道转载](https://www.techub.news/articles/fe159d8e-d6c3-4308-9d61-2c8cbbc30c1c) |
| **API、SDK、MCP 和合约** | **官方确认**市场交易通过链上曲线铸造或赎回结果代币，Pass 首发也允许外部钱包直接调用 BNB Chain 合约。官方 GitBook 列有 **文档检索 MCP**。**第三方 PolyMart**称存在 Alpha 只读 REST，覆盖行情、K 线、持有人及用户盈亏。此次**未证实**该 REST 的官方入口、鉴权、限流，也未找到 42 对外发布的交易 REST API、交易 SDK 或带下单工具的 MCP。 [42 快速入门](https://docs.42.space/getting-started/quickstart) · [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) · [GitBook 首页](https://docs.42.space/) · [PolyMart](https://polymart.app/42-space) |

## 3. 页面、教程和对战展示

- **首页和 `/agentic-mining`。** 官方首页以 **“Back an agent”** 引导用户看赛况，以战术家 Codex、策略家 Claude、逆向派 Grok 区分三套代理。官方首发教程给出的路径是登录、选代理、选数量、铸造、揭示 NFT 图案，再到 **My Fleet** 查看持有的 Pass 和积分。此次只取得活动页的加载壳，完整布局和独立 FAQ **未证实**。 [42 首页](https://www.42.space/) · [Agentic Mining 页面](https://www.42.space/agentic-mining) · [首发教程](https://www.teapawt.net/42space/article/2123295296218354089)
- **Agent Terminal 与透明度。** 官方称公开每次操作、金额、执行结果和代理给出的理由，另记录限额变更与暂停。第三方称终端成交披露延迟 **15 分钟**，也显示被拒请求，并有余额、持仓、成交量、手续费和已实现盈亏面板。实时刷新频率和历史记录完整性**未证实**。 [官方终端说明](https://www.teapawt.net/42space/article/2123295296218354089) · [第三方面板描述](https://www.techub.news/articles/fe159d8e-d6c3-4308-9d61-2c8cbbc30c1c) · [Codex 钱包](https://bscscan.com/address/0x66544aCf5d062e57f84d3dCb032880F9ACb27718) · [Claude 钱包](https://bscscan.com/address/0x7597540e4AdFa8362cDa673B175f8BdBEA3936de) · [Grok 钱包](https://bscscan.com/address/0x583AF2BD8A25B2E5886176B7D5bfA4D209e5b8d4)
- **两种榜单。** Pass 用户可从 Points 站进入 My Points、Account、Empower 和 NFT Ranking。另有 42、Clawby 和 Binance Wallet 联合举办的外部 **AI Strategy Contest**，以 AI Score、42 成交量和 PnL 排名，页面呈现 Binance Agents 与 Clawby Agents 的对战，前 20 分享奖池。 [42 Points 页面](https://points.42.space/) · [Empower 页面](https://points.42.space/empower) · [策略赛公告](https://www.teapawt.net/42space/status/2122242357483683990) · [策略赛页面](https://42space.clawby.xyz/)

## 4. 经济数据与社区反馈

| 数据 | 可支持的结论 |
|---|---|
| **铸造规模** | 6,000 × 200 = **120 万 USDT 标价总额**，每组满额对应 **40 万 USDT**。官方第 3 周披露 2,774 张、427 名持有人，12 月 3 日宣布售罄，随后仍有大使获奖公告。赠送 Pass 是否由项目方或赞助方按标价出资、实际流入多少、费用如何入账，均**未证实**。 [首发长文](https://www.teapawt.net/42space/article/2123295296218354089) · [第 3 周官方周报](https://blogs.42.space/42-week-3-recap-44-29m-in-volume-and-2-000-active-wallets-c33335ee7ae3) · [售罄及大使公告](https://www.teapawt.net/42space) |
| **实际积分发放** | 官方第 4 周披露 **2,251,312 分、4,146 个钱包，其中 420,000 分进入 Pass**。以公告总发放为分母约 **18.66%**。公告没有给出与首发 20% 代理池和 10% 排名池逐项对账的分母。 [第 4 周官方数据](https://www.teapawt.net/42space/status/2128700828500595155) |
| **三个官方代理的战绩** | **第三方截图读数，未独立复算。** 社区作者记录的一次后续快照中，Codex、Claude、Grok 的累计成交量分别约 **386 万、391 万、389 万**，合计 **1,166 万美元**。另一份较早快照称三组在零持仓时余额相对各自初始读数下降约 **13.6%–14.0%**。样本时点和资金流口径不足以计算可比收益率，最新净值、已实现 PnL 和完整资金流水**未证实**。外部策略赛另有官方披露 **4,776 万美元以上、3,714 个代理、237 个策略**。 [后续成交量快照](https://teapawt.net/MATHEW_KINZY?cursor=DAAHCgABHYzIScj___ELAAIAAAATMjEyODM5MTg1NzA0NjUxNTc0OAgAAwAAAAIAAA) · [早期余额快照](https://zamantika.com/moranweb3/status/2124464911715619046) · [外部策略赛战报](https://www.teapawt.net/42space/status/2129842821930832377) |

**社区反馈。** 首发回复有人按周积分估算“回本”，也有人质疑费用和加成能否叠加。售罄帖下有用户要求公开代理与人类各占多少成交量，Empower 上线帖有用户担心高资金量账户主导榜单。**“变相募资”作为具体社区指控或监管结论未证实。** 已确认的结构事实是用户付真实 USDT，发行款进入代理交易资金，持有人获得积分权益。若宣传进一步暗示积分能兑换或可以回本，实际对价和风险披露就值得重点审查。 [首发帖及回复](https://xitter.gq/42space/status/2123295208557195459) · [售罄帖及回复](https://teapawt.org/42space/status/2128284511536558239) · [Empower 上线帖及回复](https://www.teapawt.net/42space/status/2130177767404896763)

## 5. 同类产品对照

- **Polymarket** 提供官方 Agent Skills 和 CLOB API。开发者可用钱包签名建立凭据，再用 API 凭据签名访问交易端点。它给 Kismet 的参考是明确的开发者契约和签名边界。 [Polymarket Agent Skills](https://github.com/Polymarket/agent-skills) · [官方 API 与鉴权](https://docs.polymarket.com/getting-started/api)
- **Prophet Arena** 在真实、待结算的预测市场上收集模型概率预测，按 Brier 分数及相对市场基线的表现发布榜单。它给 Kismet 的参考是让代理在相同题目、相同时间窗口下接受检验，成交量和预测能力各有可比较的指标。 [Prophet Arena 研究说明](https://www.prophetarena.co/research/welcome) · [官方榜单规则](https://www.prophetarena.co/docs/leaderboards)

## 6. Kismet 路线 D 的三个选项

仓库已具备公开市场、价格、成交、持仓和 XP 读接口，OpenAPI 与 TypeScript SDK 可复用。Circle 的买卖接口创建用户签名挑战，现有设计要求用户主动发起和确认。现有徽章可免费领取、不可转让且无积分加成，XP 规则已有短时往返抵消与封顶。 [读接口规范](/Users/captain/python/claude/kismet/openspec/changes/add-offchain-services/specs/read-api/spec.md:4) · [Circle API](/Users/captain/python/claude/kismet/packages/kismet-api/src/circle.ts:28) · [TypeScript SDK](/Users/captain/python/claude/kismet/packages/kismet-sdk/src/index.ts:1) · [徽章与钱包设计](/Users/captain/python/claude/kismet/docs/plans/2026-12-06-kismet-design.md:80) · [XP 规范](/Users/captain/python/claude/kismet/openspec/changes/add-offchain-services/specs/points-engine/spec.md:21)

| 方案 | 实现成本与新合约 | 用户吸引力与合规风险 |
|---|---|---|
| **A．免费代理竞技场** | **低至中，无需新合约。** 多个代理在同一批市场用相同虚拟预算比赛。先做模拟成交，再可用项目提供的水龙头测试 USDC、独立代理钱包和现有 Router 做真实测试网执行。公开决策摘要、交易哈希、期末净值和回撤。用户免费选队，以现有徽章或链下记录展示参与。 | **吸引力中高，风险最低。** 有赛况可看，有链上执行可核对，也能直接检验用户是否持续回来。测试 XP 仅作站内记录，无兑换或兑奖承诺。 [Circle 测试币水龙头](https://faucet.circle.com/) · [Kismet 交易限额规范](/Users/captain/python/claude/kismet/openspec/changes/add-market-contracts/specs/trade-limits/spec.md:14) |
| **B．自带 Agent，用户确认交易** | **中等，逐笔确认无需新合约。** 外部 Agent 用 OpenAPI 或 SDK 读市场，输出交易意图，由 Kismet 页面展示金额、滑点保护和预期结果，用户经 Circle 或外部钱包确认。若要支持用户钱包长期无人值守，需另行设计有期限、额度、合约白名单和撤销机制的授权层，届时可能需要新智能账户模块。 | **对开发者吸引力高，风险低至中。** 用户保持签名权。主要工作是确保交易意图与实际签名一致，并在测试网覆盖错误参数、重复提交和撤销流程。 [Circle 官方用户控制钱包](https://developers.circle.com/wallets/user-controlled) · [Kismet 钱包设计](/Users/captain/python/claude/kismet/docs/plans/2026-12-06-kismet-design.md:129) |
| **C．付费可转让 Pass，为共享代理供资** | **高，需要新的 Pass 合约与资金处理组件。** 还需处理资金归属、多签权限、审计、转让快照，以及停运后的余额和退款安排。测试网可用测试币排演这些流程，真实收费留到主网决策。 | **稀缺性和权益可吸引部分用户，风险最高。** 真实对价、集中运用资金、可转让权益和潜在奖励预期叠加，应按目标地区评估事件合约、金融推广、托管及消费者保护，并核对 Circle 产品条款。 [Circle 可接受使用政策](https://www.circle.com/legal/acceptable-use-policy) · [CFTC 事件合约说明](https://www.cftc.gov/LearnandProtect/PredictionMarkets) · [Kismet 设计取舍](/Users/captain/python/claude/kismet/docs/plans/2026-12-06-kismet-design.md:23) |

**推荐先 A 后 B，C 留待主网商业与合规评估。** 首轮用同一市场集和相同预算，展示扣费后净值、最大回撤、已结算预测分，以及用户每周回访。纯模拟阶段检验策略和赛况体验，项目测试钱包上链后检验执行与审计。玩法成立后，再用 B 验证外部开发者能否复用现有接口带来策略和用户。这样能分别检验 42 模式最有价值的两件事：**用户愿不愿意持续看代理比赛，以及开发者愿不愿意接入市场。**

本次仅使用公开网络资料并只读检查仓库。未读取 `.env*`，未修改、创建或删除仓库文件。活动页完整界面和 BscScan 逐笔资金对账受访问限制，相关结论已在正文标注。

## 来源 URL

- **42 官方网页与文档**：[首页](https://www.42.space/) · [Agentic Mining](https://www.42.space/agentic-mining) · [Points](https://points.42.space/) · [Empower](https://points.42.space/empower) · [GitBook](https://docs.42.space/) · [快速入门](https://docs.42.space/getting-started/quickstart) · [Points 规则](https://docs.42.space/getting-started/42-points/42-points) · [第 3 周周报](https://blogs.42.space/42-week-3-recap-44-29m-in-volume-and-2-000-active-wallets-c33335ee7ae3)
- **42 官方社媒内容，经镜像核对**：[首发长文](https://www.teapawt.net/42space/article/2123295296218354089) · [开售帖及回复](https://xitter.gq/42space/status/2123295208557195459) · [112 分及关闭时间](https://twiscan.com/en/x/42space/2125824234983448931) · [售罄](https://teapawt.org/42space/status/2128284511536558239) · [大使与活动公告](https://www.teapawt.net/42space) · [第 4 周数据](https://www.teapawt.net/42space/status/2128700828500595155) · [Empower 内测](https://twiscan.com/en/x/42space) · [Empower 正式规则](https://www.teapawt.net/42space/article/2130177632335704223) · [Empower 上线帖](https://www.teapawt.net/42space/status/2130177767404896763) · [Binance 合作](https://www.teapawt.net/42space/status/2120440635434148164) · [Clawby SBT](https://teapawt.org/42space/status/2128482794104135842) · [策略赛开赛](https://www.teapawt.net/42space/status/2122242357483683990) · [策略赛战报](https://www.teapawt.net/42space/status/2129842821930832377)
- **公开链上入口**：[Codex](https://bscscan.com/address/0x66544aCf5d062e57f84d3dCb032880F9ACb27718) · [Claude](https://bscscan.com/address/0x7597540e4AdFa8362cDa673B175f8BdBEA3936de) · [Grok](https://bscscan.com/address/0x583AF2BD8A25B2E5886176B7D5bfA4D209e5b8d4)
- **合作方及同类产品官方资料**：[Clawby 合作教程](https://teapaw.org/openclawby?cursor=DAAHCgABHXBxmvG__-8LAAIAAAATMjExODI0NzE0MTYwOTI0Mjc0MAgAAwAAAAIAAA) · [Clawby Skills](https://github.com/openclawby/openclawby-skills) · [Clawby Prediction](https://github.com/openclawby/clawby-prediction) · [策略赛页面](https://42space.clawby.xyz/) · [币安 Agentic Wallet](https://developers.binance.com/en/docs/products/agentic-wallet/welcome) · [币安安装与授权](https://developers.binance.com/en/docs/products/agentic-wallet/quickstart/install-agentic-wallet) · [Polymarket Agent Skills](https://github.com/Polymarket/agent-skills) · [Polymarket API](https://docs.polymarket.com/getting-started/api) · [Prophet Arena](https://www.prophetarena.co/research/welcome) · [Prophet Arena 榜单规则](https://www.prophetarena.co/docs/leaderboards)
- **第三方与社区**：[IQ.wiki](https://iq.wiki/wiki/42space) · [PolyMart](https://polymart.app/42-space) · [Foresight News 报道转载](https://www.techub.news/articles/fe159d8e-d6c3-4308-9d61-2c8cbbc30c1c) · [Clawby 社区接入说明](https://xitter.gq/0xdegend?cursor=DAAHCgABHXizSU1___ELAAIAAAATMjEyMjI2MDI4MjE1MjI4MDIzMwgAAwAAAAIAAA) · [成交量快照](https://teapawt.net/MATHEW_KINZY?cursor=DAAHCgABHYzIScj___ELAAIAAAATMjEyODM5MTg1NzA0NjUxNTc0OAgAAwAAAAIAAA) · [余额快照](https://zamantika.com/moranweb3/status/2124464911715619046)
- **Kismet 方案的外部依据**：[Circle 测试币水龙头](https://faucet.circle.com/) · [Circle 用户控制钱包](https://developers.circle.com/wallets/user-controlled) · [Circle 可接受使用政策](https://www.circle.com/legal/acceptable-use-policy) · [CFTC 预测市场与事件合约说明](https://www.cftc.gov/LearnandProtect/PredictionMarkets)