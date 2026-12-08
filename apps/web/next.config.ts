import { marketImageHosts, publicBlobHostname } from 'kismet-api/market-image';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

// 不使用的 Coinbase CDP SDK 由占位模块替换（原因见 src/lib/stubs/cdp-sdk.ts）。
// 注意：不要把钱包库放进 serverExternalPackages，否则 SSR 会加载 node_modules 中另一份 React，
// 与 Next 内置 React 实例不一致，导致所有页面 "Invalid hook call" 500。
const cdpStub = './src/lib/stubs/cdp-sdk.ts';

const config: NextConfig = {
  // 保留监听来源，避免 HTTPS 反代后的地区改写被识别为外部请求。
  skipProxyUrlNormalize: true,
  images: {
    remotePatterns: [
      ...marketImageHosts(process.env.MARKET_IMAGE_HOSTS),
      publicBlobHostname,
    ].map((hostname) => ({
      protocol: 'https',
      hostname,
      port: '',
      pathname: '/**',
    })),
    maximumRedirects: 0,
  },
  turbopack: {
    resolveAlias: { '@coinbase/cdp-sdk': cdpStub },
  },
  webpack(webpackConfig) {
    webpackConfig.resolve ??= {};
    webpackConfig.resolve.alias = {
      ...(webpackConfig.resolve.alias as Record<string, string>),
      '@coinbase/cdp-sdk$': new URL(cdpStub, import.meta.url).pathname,
    };
    return webpackConfig;
  },
};
export default createNextIntlPlugin()(config);
