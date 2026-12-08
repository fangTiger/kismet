import { QUESTION_BATCH_LIMIT } from 'kismet-api';
import { buildQuestionTemplate } from './question-templates';

export const questionImportLimit = 4 * 1024 * 1024;
export const questionCsvFields = [
  'chainTitle',
  'titleZh',
  'titleEn',
  'outcomes',
  'category',
  'opensAt',
  'closesAt',
  'evidenceRequirements',
  'otSeed',
  'maxSeedSpend',
  'imageUri',
] as const;

export function parseQuestionImport(
  text: string,
  format: 'csv' | 'json',
): unknown[] {
  const source = text.replace(/^\uFEFF/, '');
  if (format === 'json') {
    const rows: unknown = JSON.parse(source);
    if (
      !Array.isArray(rows) ||
      !rows.length ||
      rows.length > QUESTION_BATCH_LIMIT
    )
      throw new Error('JSON 批次必须包含 1–50 行');
    return rows;
  }

  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quote = false;
  let closed = false;
  const pushCell = () => {
    record.push(cell);
    cell = '';
    closed = false;
  };
  const pushRecord = () => {
    pushCell();
    if (record.some((value) => value.trim())) records.push(record);
    if (records.length > QUESTION_BATCH_LIMIT + 1)
      throw new Error('CSV 批次超过 50 行');
    record = [];
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char !== '"') cell += char;
      else if (source[index + 1] === '"') {
        cell += char;
        index++;
      } else {
        quote = false;
        closed = true;
      }
    } else if (char === ',') pushCell();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && source[index + 1] === '\n') index++;
      pushRecord();
    } else if (closed || (char === '"' && cell)) {
      throw new Error('CSV 引号位置无效');
    } else if (char === '"') quote = true;
    else cell += char;
  }
  if (quote) throw new Error('CSV 有未闭合引号');
  pushRecord();

  const header = records.shift()?.map((field) => field.trim()) ?? [];
  if (
    !records.length ||
    new Set(header).size !== header.length ||
    !questionCsvFields.every(
      (name) => name === 'imageUri' || header.includes(name),
    )
  )
    throw new Error('CSV 缺少必要列或题目');
  return records.map((row) => {
    if (row.length !== header.length) return {};
    const fields = Object.fromEntries(
      header.map((name, index) => [name, row[index]]),
    );
    let outcomes: unknown;
    try {
      outcomes = JSON.parse(fields.outcomes);
    } catch {
      outcomes = fields.outcomes;
    }
    const { titleZh, titleEn, ...rest } = fields;
    return { ...rest, title: { zh: titleZh, en: titleEn }, outcomes };
  });
}

export function questionImportSample(format: 'csv' | 'json') {
  const item = {
    ...buildQuestionTemplate({
      kind: 'threshold',
      asset: 'BTC',
      threshold: '100000',
      date: '2030-01-07',
    })!,
    opensAt: '2030-01-02T00:00:00Z',
    closesAt: '2030-01-07T23:59:59Z',
    otSeed: '10000000000000000',
    maxSeedSpend: '2000000',
    imageUri: '',
  };
  if (format === 'json') return JSON.stringify([item], null, 2) + '\n';
  const flat = {
    ...item,
    titleZh: item.title.zh,
    titleEn: item.title.en,
    outcomes: JSON.stringify(item.outcomes),
  };
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  return `${questionCsvFields.join(',')}\r\n${questionCsvFields.map((name) => quote(flat[name])).join(',')}\r\n`;
}
