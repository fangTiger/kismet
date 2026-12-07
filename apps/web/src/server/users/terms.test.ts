import { readFileSync } from 'node:fs';
import { keccak256, stringToHex } from 'viem';
import { afterEach, expect, it, vi } from 'vitest';
import { readOfficialTerms, readPublishedTerms } from './terms';

afterEach(() => vi.restoreAllMocks());

it('以版本化的双语原文计算签名哈希', () => {
  const normalize = (text: string) =>
    text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .normalize('NFC')
      .trim();
  const zh = normalize(readFileSync('content/terms/v1.zh.md', 'utf8'));
  const en = normalize(readFileSync('content/terms/v1.en.md', 'utf8'));
  expect(zh).not.toMatch(/赌|博彩|下注|运气|彩票/);
  expect(en).not.toMatch(/\b(?:gamble|gambling|bet|betting|casino|lottery)\b/i);
  const contentHash = keccak256(stringToHex(JSON.stringify([zh, en])));
  expect(readPublishedTerms()).toEqual({ version: 'v1', contentHash, zh, en });
  expect(readOfficialTerms({})).toEqual({ version: 'v1', contentHash });
});

it('环境配置优先，版本或哈希与正文偏离时告警', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const override = { version: 'v2', contentHash: `0x${'f'.repeat(64)}` };
  expect(readOfficialTerms(override)).toEqual(override);
  expect(warn).toHaveBeenCalledOnce();
  expect(readOfficialTerms({ version: 'v2' })).toBeUndefined();
});
