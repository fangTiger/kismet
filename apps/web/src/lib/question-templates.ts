import { formatUnits, parseUnits } from 'viem';
import { z } from 'zod';

export const templateKinds = [
  'threshold',
  'range',
  'sports',
  'event',
  'choice',
] as const;
export type TemplateKind = (typeof templateKinds)[number];

export const templateFields = {
  threshold: ['asset', 'threshold', 'date'],
  range: ['asset', 'count', 'minimum', 'maximum', 'date'],
  sports: ['homeZh', 'homeEn', 'awayZh', 'awayEn', 'date'],
  event: ['subjectZh', 'subjectEn', 'date'],
  choice: ['subjectZh', 'subjectEn', 'choices'],
} as const;

export type TemplateField = (typeof templateFields)[TemplateKind][number];
export type TemplateData = { kind: TemplateKind } & Partial<
  Record<TemplateField, string>
>;
type Localized = { zh: string; en: string };
type TemplateContent = {
  chainTitle: string;
  title: Localized;
  outcomes: Localized[];
  category: string;
  evidenceRequirements: string;
};

export const yesNo = [
  { zh: '是', en: 'Yes' },
  { zh: '否', en: 'No' },
];
const dateSchema = z.iso.date();
const pricePrecision = 8;

function price(value: string) {
  return /^\d+(?:\.\d{1,6})?$/.test(value) && value.length <= 24
    ? parseUnits(value, pricePrecision)
    : undefined;
}

export function buildQuestionTemplate(
  data: TemplateData,
): TemplateContent | undefined {
  if (
    !templateFields[data.kind].every(
      (field) =>
        (data.kind === 'range' && data.count === '2' && field === 'maximum') ||
        data[field]?.trim(),
    )
  )
    return;
  const {
    kind,
    date = '',
    asset = '',
    threshold = '',
    minimum = '',
    maximum = '',
    count,
    homeZh = '',
    homeEn = '',
    awayZh = '',
    awayEn = '',
    subjectZh = '',
    subjectEn = '',
    choices = '',
  } = data;
  if (kind !== 'choice' && !dateSchema.safeParse(date).success) return;
  const symbol = asset.trim().toUpperCase();
  let title: Localized;
  let outcomes = yesNo;
  let category: string;
  let evidenceRequirements: string;
  switch (kind) {
    case 'threshold': {
      const target = price(threshold.trim());
      if (target === undefined) return;
      const amount = formatUnits(target, pricePrecision);
      title = {
        zh: `${symbol} 在 ${date} 收盘价会高于 ${amount} USD 吗？`,
        en: `Will ${symbol} close above ${amount} USD on ${date}?`,
      };
      category = 'crypto';
      evidenceRequirements = `以 CoinGecko 公布的 ${symbol} 在 ${date} 的 UTC 日线 USD 收盘价判定。 / Use the CoinGecko UTC daily USD close for ${symbol} on ${date}.`;
      break;
    }
    case 'range': {
      const low = price(minimum.trim());
      const size = Number(count);
      const high = size === 2 ? low : price(maximum.trim());
      if (
        low === undefined ||
        high === undefined ||
        !Number.isInteger(size) ||
        size < 2 ||
        size > 8 ||
        (size > 2 && high <= low)
      )
        return;
      const step = (high - low) / BigInt(Math.max(1, size - 2));
      const bounds = Array.from({ length: size - 1 }, (_, index) =>
        formatUnits(
          index === size - 2 ? high : low + BigInt(index) * step,
          pricePrecision,
        ),
      );
      outcomes = Array.from({ length: size }, (_, index) => {
        const label =
          index === 0
            ? `< ${bounds[0]} USD`
            : index === size - 1
              ? `≥ ${bounds[index - 1]} USD`
              : `${bounds[index - 1]} – < ${bounds[index]} USD`;
        return { en: label, zh: label };
      });
      title = {
        zh: `${symbol} 在 ${date} 的收盘价会落在哪个区间？`,
        en: `Where will ${symbol} close on ${date} (${bounds[0]}–${bounds.at(-1)} USD, ${size} outcomes)?`,
      };
      category = 'crypto';
      evidenceRequirements = `以 CoinGecko 公布的 ${symbol} 在 ${date} 的 UTC 日线 USD 收盘价判定，区间含下界、不含上界。 / Use the CoinGecko UTC daily USD close for ${symbol} on ${date}. Upper bounds are exclusive.`;
      break;
    }
    case 'sports':
      title = {
        zh: `${date} ${homeZh.trim()} 对 ${awayZh.trim()} 的比赛结果是什么？`,
        en: `What will be the result of ${homeEn.trim()} vs ${awayEn.trim()} on ${date}?`,
      };
      outcomes = [
        { zh: homeZh.trim(), en: homeEn.trim() },
        { zh: awayZh.trim(), en: awayEn.trim() },
        { zh: '平局', en: 'Draw' },
      ];
      category = 'sports';
      evidenceRequirements =
        '以赛事主办方公布的常规时间正式比分为准。 / Use the official regulation-time score published by the organizer.';
      break;
    case 'event':
      title = {
        zh: `截至 ${date}（UTC）会发生以下事件吗？${subjectZh.trim()}`,
        en: `Will this happen by the end of ${date} (UTC)? ${subjectEn.trim()}`,
      };
      category = 'other';
      evidenceRequirements =
        '根据截止日前（含当日 UTC）公开的权威公告判定；请填写具体来源。 / Use the authoritative public record through the deadline in UTC; specify the source.';
      break;
    case 'choice':
      title = { zh: subjectZh.trim(), en: subjectEn.trim() };
      outcomes = choices
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const [zh, en, extra] = line.split('|').map((part) => part.trim());
          return { zh: zh ?? '', en: extra === undefined ? (en ?? '') : '' };
        });
      if (
        outcomes.length < 2 ||
        outcomes.length > 32 ||
        outcomes.some(({ zh, en }) => !zh || !en)
      )
        return;
      category = 'other';
      evidenceRequirements =
        '请填写可验证的数据来源与唯一结果的判定规则。 / Specify a verifiable source and the rule for selecting one outcome.';
      break;
  }
  return {
    chainTitle: title.en,
    title,
    outcomes,
    category,
    evidenceRequirements,
  };
}
