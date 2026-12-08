import { expect, it } from 'vitest';
import { buildQuestionTemplate, type TemplateData } from './question-templates';
import { parseQuestionImport, questionImportSample } from './question-import';

it('支持 CSV 引号、中英文结果和 JSON 下载往返', () => {
  const json = parseQuestionImport(questionImportSample('json'), 'json');
  expect(parseQuestionImport(questionImportSample('csv'), 'csv')).toEqual(json);
});

it('用精确小数边界生成覆盖两端的价格区间', () => {
  const template: TemplateData = {
    kind: 'range',
    asset: 'ETH',
    date: '2030-01-05',
    minimum: '0.1',
    maximum: '0.3',
    count: '4',
  };
  const draft = buildQuestionTemplate(template);
  expect(draft?.outcomes.map(({ en }) => en)).toEqual([
    '< 0.1 USD',
    '0.1 – < 0.2 USD',
    '0.2 – < 0.3 USD',
    '≥ 0.3 USD',
  ]);
});
