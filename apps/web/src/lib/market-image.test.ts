import { describe, expect, it } from 'vitest';
import {
  allowedMarketImage,
  chainMarketImage,
  marketImageHosts,
} from 'kismet-api';

describe('市场图片', () => {
  it('按精确主机匹配 HTTPS 图床，拒绝认证信息、端口和子域', () => {
    const hosts = marketImageHosts(' CDN.example , images.example, *.example ');
    expect(allowedMarketImage('https://cdn.example/a.png?q=1', hosts)).toBe(
      'https://cdn.example/a.png?q=1',
    );
    for (const value of [
      'http://cdn.example/a.png',
      'https://cdn.example.evil.test/a.png',
      'https://a.cdn.example/a.png',
      'https://u:p@cdn.example/a.png',
      'https://cdn.example:444/a.png',
    ]) {
      expect(allowedMarketImage(value, hosts)).toBeUndefined();
    }
  });

  it('将链上地址解析为受白名单约束的网关', () => {
    expect(chainMarketImage('ipfs://QmTest/image.png')).toBe(
      'https://ipfs.io/ipfs/QmTest/image.png',
    );
    expect(chainMarketImage('ar://123abc', ['cdn.example'])).toBeUndefined();
  });
});
