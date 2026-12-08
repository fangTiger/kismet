import { and, eq, inArray, lte, gte, asc, desc, notInArray } from 'drizzle-orm';
import {
  adminEndpoints,
  questionInputSchema,
  type ResponseBody,
} from 'kismet-api';
import { keccak256, stringToHex, type Hash } from 'viem';
import type { z } from 'zod';
import type { Database } from '../db/client';
import { questionBank } from '../db/schema';
import type { QuestionInput } from './questions';

export type BatchInput = z.output<typeof adminEndpoints.previewQuestions.body>;
export type BatchAction = z.output<typeof adminEndpoints.actOnQuestions.body>;
export type ListInput = z.output<typeof adminEndpoints.questions.query>;
type Preview = ResponseBody<typeof adminEndpoints.previewQuestions>;

export async function preflightQuestions(
  { rows, status }: BatchInput,
  {
    db,
    tick,
    titleUsed,
    seedBalance,
    now,
    imageAllowed,
    existingIds,
  }: {
    db: Database;
    tick: () => Promise<bigint>;
    titleUsed: (hash: Hash) => Promise<boolean>;
    seedBalance?: () => Promise<bigint>;
    now: () => Date;
    existingIds?: string[];
    imageAllowed: (uri: string) => boolean;
  },
) {
  const candidates = rows.map((row) => {
    const data = row && typeof row === 'object' ? row : {};
    const title = questionInputSchema.shape.chainTitle.safeParse(
      'chainTitle' in data ? data.chainTitle : undefined,
    ).data;
    const cap = questionInputSchema.shape.maxSeedSpend.safeParse(
      'maxSeedSpend' in data ? data.maxSeedSpend : undefined,
    ).data;
    return {
      title,
      cap,
      parsed: questionInputSchema.safeParse({ ...data, status }),
    };
  });
  const titleCounts = new Map<string, number>();
  for (const { title } of candidates) {
    if (title) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const titles = [...titleCounts.keys()];
  const [existing, curveTick, balance] = await Promise.all([
    titles.length
      ? db
          .select({ title: questionBank.chainTitle })
          .from(questionBank)
          .where(
            and(
              inArray(questionBank.chainTitle, titles),
              existingIds
                ? notInArray(questionBank.id, existingIds)
                : undefined,
            ),
          )
      : [],
    candidates.some(({ parsed }) => parsed.success)
      ? tick().catch(() => 0n)
      : 0n,
    seedBalance?.().catch(() => null) ?? null,
  ]);
  const local = new Set(existing.map(({ title }) => title));
  const used = new Map<string, boolean | null>();
  const toCheck = titles.filter((title) => !local.has(title));
  // 限制并发 RPC 请求，避免一次预检挤满连接。
  for (let start = 0; start < toCheck.length; start += 8) {
    await Promise.all(
      toCheck.slice(start, start + 8).map(async (title) => {
        used.set(
          title,
          await titleUsed(keccak256(stringToHex(title))).catch(() => null),
        );
      }),
    );
  }

  const checkedAt = now();
  const valid: { input: QuestionInput; number: number }[] = [];
  const reports: Preview['rows'] = candidates.map(
    ({ title = '', cap, parsed: result }, index) => {
      const number = index + 1;
      const errors: Preview['rows'][number]['errors'] = [];
      const warnings: Preview['rows'][number]['warnings'] = [];
      if ((titleCounts.get(title) ?? 0) > 1)
        errors.push({ code: 'batchDuplicate' });
      if (local.has(title)) errors.push({ code: 'bankDuplicate' });
      if (used.get(title) === true) errors.push({ code: 'chainDuplicate' });
      if (used.get(title) === null) errors.push({ code: 'chainUnavailable' });
      if (balance !== null && cap !== undefined && cap > balance)
        warnings.push({ code: 'rowBudget' });
      if (!result.success) {
        const keys = questionInputSchema.keyof();
        const fields = new Set(
          result.error.issues.map(({ path }) => keys.safeParse(path[0]).data),
        );
        for (const field of fields) errors.push({ code: 'field', field });
        return { number, title, errors, warnings };
      }
      const input = result.data;
      if (input.opensAt >= input.closesAt) errors.push({ code: 'timeOrder' });
      if (input.opensAt <= checkedAt) {
        if (status === 'scheduled') errors.push({ code: 'opensPast' });
        else warnings.push({ code: 'opensPast' });
      }
      if (input.imageUri && !imageAllowed(input.imageUri))
        errors.push({ code: 'imageHost' });
      if (!curveTick) {
        if (!errors.some(({ code }) => code === 'chainUnavailable'))
          errors.push({ code: 'chainUnavailable' });
      } else if (input.otSeed % curveTick) errors.push({ code: 'tick' });
      if (!errors.length) valid.push({ input, number });
      return { number, title, errors, warnings };
    },
  );

  const total = candidates.reduce((sum, { cap }) => sum + (cap ?? 0n), 0n);
  const groups: number[][] = [];
  let group: number[] = [];
  let spend = 0n;
  for (const { input, number } of valid
    .slice()
    .sort(
      (a, b) =>
        a.input.opensAt.getTime() - b.input.opensAt.getTime() ||
        a.number - b.number,
    )) {
    if (balance !== null && input.maxSeedSpend > balance) continue;
    if (
      balance !== null &&
      group.length &&
      spend + input.maxSeedSpend > balance
    ) {
      groups.push(group);
      group = [];
      spend = 0n;
    }
    group.push(number);
    spend += input.maxSeedSpend;
  }
  if (group.length) groups.push(group);
  const preview: Preview = {
    rows: reports,
    balance: balance?.toString() ?? null,
    totalSeedSpend: total.toString(),
    warnings:
      balance === null
        ? ['balanceUnavailable']
        : total > balance
          ? ['budget']
          : [],
    groups,
  };
  return { preview, valid };
}

export async function readQuestionPage(db: Database, input: ListInput) {
  const { page, pageSize, status, category, opensFrom, opensTo, sort } = input;
  const filters = and(
    status ? eq(questionBank.status, status) : undefined,
    category ? eq(questionBank.category, category) : undefined,
    opensFrom ? gte(questionBank.opensAt, opensFrom) : undefined,
    opensTo ? lte(questionBank.opensAt, opensTo) : undefined,
  );
  const order =
    sort === 'opensAsc'
      ? asc(questionBank.opensAt)
      : sort === 'opensDesc'
        ? desc(questionBank.opensAt)
        : desc(questionBank.createdAt);
  return db.transaction(
    async (tx) => {
      const total = await tx.$count(questionBank, filters);
      const rows = await tx
        .select()
        .from(questionBank)
        .where(filters)
        .orderBy(order, asc(questionBank.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      const categories = await tx
        .selectDistinct({ name: questionBank.category })
        .from(questionBank)
        .orderBy(asc(questionBank.category));
      return { rows, total, categories: categories.map(({ name }) => name) };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
