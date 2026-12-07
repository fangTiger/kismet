import { describe, expect, it } from 'vitest';
import zh from '../../messages/zh.json';
import en from '../../messages/en.json';
import {
  formatUsdc,
  formatOt,
  formatPrice,
  formatProbability,
  formatRelativeTime,
  countdownParts,
} from './format';
import { withImpliedProbabilities, priceRange } from './market-data';

function flatten(messages: object, prefix = ''): [string, string][] {
  return Object.entries(messages).flatMap(([key, value]) => {
    const path = prefix + key;
    return typeof value === 'string'
      ? [[path, value]]
      : flatten(value, path + '.');
  });
}

describe('站点文案与市场格式化', () => {
  it('双语键一致且所有文案均符合信息市场用词', () => {
    const chinese = flatten(zh);
    const english = flatten(en);
    expect(chinese.length).toBeGreaterThan(0);
    expect(chinese.map(([key]) => key).sort()).toEqual(
      english.map(([key]) => key).sort(),
    );
    for (const [key, text] of chinese)
      expect(text, key).not.toMatch(/赌|博彩|下注|运气|彩票/);
    for (const [key, text] of english)
      expect(text, key).not.toMatch(
        /\b(?:gamble|gambling|bet|betting|casino|lottery)\b/i,
      );
  });

  it('保持代币小数精度、大整数精度及本地化百分比', () => {
    expect(formatUsdc('1234567890', 'en')).toBe('1,234.56789');
    expect(formatUsdc('1', 'zh')).toBe('0.000001');
    expect(formatOt('9007199254740993000000000000000001', 'en')).toBe(
      '9,007,199,254,740,993.000000000000000001',
    );
    expect(formatPrice('300000000000000000', 'en')).toBe('0.3000');
    expect(formatProbability('375000000000000000', 'zh')).toBe('37.5%');
  });

  it('倒计时归零并支持中英文相对时间', () => {
    expect(countdownParts('100', 101)).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
    });
    expect(countdownParts('90061', 0)).toEqual({
      days: 1,
      hours: 1,
      minutes: 1,
      seconds: 1,
    });
    expect(formatRelativeTime('940', 1000, 'en')).toBe('1 minute ago');
    expect(formatRelativeTime('940', 1000, 'zh')).toBe('1分钟前');
  });

  it('以全部结果边际价格之和归一化，并限制历史时间桶', () => {
    const result = withImpliedProbabilities([
      { price: '300000000000000000' },
      { price: '500000000000000000' },
    ]);
    expect(
      result.map(({ impliedProbability }) =>
        formatProbability(impliedProbability, 'en'),
      ),
    ).toEqual(['37.5%', '62.5%']);
    expect(
      withImpliedProbabilities([{ price: '0' }])[0]?.impliedProbability,
    ).toBe('0');
    expect(priceRange('1m', 'day', 2_000_000)).toEqual({
      from: '1970061',
      to: '2000001',
    });
    expect(priceRange('1d', 'month', 3_000_000)).toEqual({
      from: '408001',
      to: '3000001',
    });
  });
});
