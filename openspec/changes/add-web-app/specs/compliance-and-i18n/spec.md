## ADDED Requirements

### Requirement: 地区拦截
系统 SHALL 在 `proxy.ts` 中按请求国家（Vercel 提供的地理信息）拦截受限地区（列表可配置，默认包含美国等预测市场受监管地区），被拦截请求返回说明页且不能访问交易与登录入口；拦截 MUST 同时覆盖用户写接口、Circle 钱包服务端路由与后台以外的所有写操作；读 API 与静态页面的拦截范围可配置。地区信息在 Next.js 16 `proxy.ts` 中读取 `x-vercel-ip-country` 请求头。

#### Scenario: 受限地区访问
- **WHEN** 来自受限地区的请求访问首页
- **THEN** 返回地区受限说明页

#### Scenario: 受限地区浏览只读页面
- **WHEN** `RESTRICT_READS=false` 且受限地区访问条款、风险提示或排行榜
- **THEN** 页面正常渲染，排行榜按匿名访客展示，交易和钱包登录入口保持关闭

#### Scenario: 运营后台地区放行
- **WHEN** `ADMIN_ALLOW_RESTRICTED=true` 且受限地区访问 `/[locale]/admin` 或其子页
- **THEN** 正常进入后台页面，继续执行 SIWE 登录和地址白名单校验

### Requirement: 风险提示与条款
首页与交易面板 SHALL 显示风险提示；系统 SHALL 提供用户条款页面，包含：测试网性质、信息市场定位、暂停会冻结交易与领奖、超时结算按持仓比例分配（非原价退款）、手续费与赎回税不退、测试网 XP 与徽章无货币价值；首次交易前 MUST 要求用户勾选同意条款。

#### Scenario: 首次交易需同意条款
- **WHEN** 用户首次提交交易
- **THEN** 先弹出条款确认，同意后才继续

### Requirement: 文案与双语
界面文案 SHALL 统一使用"信息市场/预测"表述，不使用"赌、博彩、运气"类措辞；系统 SHALL 支持中文与英文切换并记住用户选择，默认按浏览器语言。

#### Scenario: 切换语言
- **WHEN** 用户切换为英文
- **THEN** 全站文案切换为英文且刷新后保持
