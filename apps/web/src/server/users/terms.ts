import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { userWriteEndpoints } from 'kismet-api';
import { keccak256, stringToHex } from 'viem';
import type { z } from 'zod';

const officialTermsSchema = userWriteEndpoints.acceptTerms.body.pick({
  version: true,
  contentHash: true,
});

export type OfficialTerms = z.output<typeof officialTermsSchema>;

const chineseFile = 'v1.zh.md';
const englishFile = 'v1.en.md';
let document: (OfficialTerms & { zh: string; en: string }) | undefined;
const warned = new Set<string>();

function normalize(text: string) {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .normalize('NFC')
    .trim();
}

export function readPublishedTerms() {
  if (document) return document;
  const zh = normalize(
    readFileSync(join(process.cwd(), 'content/terms', chineseFile), 'utf8'),
  );
  const en = normalize(
    readFileSync(join(process.cwd(), 'content/terms', englishFile), 'utf8'),
  );
  const version = chineseFile.replace(/\.zh\.md$/, '');
  // 按中文、英文顺序序列化为 JSON 数组，对其 UTF-8 字节计算 Keccak-256。
  const contentHash = keccak256(stringToHex(JSON.stringify([zh, en])));
  document = { version, contentHash, zh, en };
  return document;
}

export function readOfficialTerms(
  config: { version?: string; contentHash?: string } = {
    version: process.env.TERMS_VERSION,
    contentHash: process.env.TERMS_CONTENT_HASH,
  },
): OfficialTerms | undefined {
  const { version, contentHash } = readPublishedTerms();
  if (config.version === undefined && config.contentHash === undefined)
    return { version, contentHash };

  const parsed = officialTermsSchema.safeParse(config).data;
  const warning = !parsed
    ? '条款环境配置无效，需同时配置有效的版本和哈希'
    : parsed.version !== version || parsed.contentHash !== contentHash
      ? '条款环境配置与仓库正文版本或哈希不一致'
      : undefined;
  if (warning && !warned.has(warning)) {
    warned.add(warning);
    console.warn(warning);
  }
  return parsed;
}
