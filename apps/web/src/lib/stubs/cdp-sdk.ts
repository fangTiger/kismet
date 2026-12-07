// @coinbase/cdp-sdk 的占位模块。
// RainbowKit → @wagmi/connectors(baseAccount) → @base-org/account 的 Node 入口会静态引入 CDP SDK，
// 后者又引用未安装的可选依赖 @x402/*，导致服务端渲染打包失败。Kismet 不使用 Base 订阅支付，
// 因此在打包时用本模块替换；一旦被调用即明确报错。
export class CdpClient {
  constructor() {
    throw new Error('Kismet 未启用 Coinbase CDP 订阅支付功能');
  }
}
