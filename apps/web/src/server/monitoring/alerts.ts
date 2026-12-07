import { and, desc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { Address } from 'viem';
import type { Database } from '../db/client';
import { alerts, auditLog } from '../db/schema';

const DEFAULT_COOLDOWN_MS = 60 * 60_000;

export interface AlertInput {
  level: typeof alerts.$inferInsert.level;
  type: string;
  subject: string;
  details: Record<string, unknown>;
  /** 索引事件按交易哈希和日志位置标识，重读事件时保持原发生次数。 */
  once?: boolean;
}

export type AlertSink = (input: AlertInput) => Promise<void>;
type PushAlert = (input: AlertInput) => Promise<void>;

function createTelegramPush(): PushAlert | undefined {
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = process.env;
  if (!token || !chatId) return undefined;

  return async ({ level, type, subject, details }) => {
    const message = [
      level === 'critical' ? '严重告警' : '警告',
      type,
      subject,
      JSON.stringify(details),
    ]
      .join('\n')
      .slice(0, 4_000);
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: message }),
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) throw new Error('Telegram 推送失败');
  };
}

export function createAlertSink(
  db: Database,
  {
    now = () => new Date(),
    cooldownMs = Number(process.env.ALERT_COOLDOWN_MS ?? DEFAULT_COOLDOWN_MS),
    push = createTelegramPush(),
  }: { now?: () => Date; cooldownMs?: number; push?: PushAlert | null } = {},
): AlertSink {
  if (!Number.isSafeInteger(cooldownMs) || cooldownMs <= 0)
    throw new RangeError('告警冷却毫秒数必须为正整数');

  return async (input) => {
    const { once, ...entry } = input;
    const timestamp = now();
    const notify = await db.transaction(async (tx) => {
      const insert = tx.insert(alerts).values({
        ...entry,
        firstSeenAt: timestamp,
        lastSeenAt: timestamp,
      });
      const [row] = await (
        once
          ? insert.onConflictDoNothing({
              target: [alerts.type, alerts.subject],
            })
          : insert.onConflictDoUpdate({
              target: [alerts.type, alerts.subject],
              set: {
                level: entry.level,
                details: entry.details,
                firstSeenAt: sql`least(${alerts.firstSeenAt}, ${timestamp.toISOString()}::timestamptz)`,
                lastSeenAt: sql`greatest(${alerts.lastSeenAt}, ${timestamp.toISOString()}::timestamptz)`,
                count: sql`${alerts.count} + 1`,
                acknowledgedAt: null,
                acknowledgedBy: null,
              },
            })
      ).returning({ id: alerts.id });
      if (!row || !push || entry.level === 'info') return false;
      // 在入库事务内预留本次推送，防止多实例在冷却窗口内重复发送。
      const claimed = await tx
        .update(alerts)
        .set({ lastNotifiedAt: timestamp })
        .where(
          and(
            eq(alerts.id, row.id),
            or(
              isNull(alerts.lastNotifiedAt),
              lte(
                alerts.lastNotifiedAt,
                new Date(timestamp.getTime() - cooldownMs),
              ),
            ),
          ),
        )
        .returning({ id: alerts.id });
      return claimed.length > 0;
    });

    if (notify && push) {
      // 推送失败保留已提交告警，持续故障在下个冷却窗口可重试。
      await push(input).catch(() => {});
    }
  };
}

export function listAlerts(
  db: Database,
  {
    limit = 100,
    includeAcknowledged = true,
  }: {
    limit?: number;
    includeAcknowledged?: boolean;
  } = {},
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new RangeError('告警列表数量须在 1 至 200 之间');
  return db
    .select()
    .from(alerts)
    .where(includeAcknowledged ? undefined : isNull(alerts.acknowledgedAt))
    .orderBy(
      desc(sql`${alerts.acknowledgedAt} is null and
        (${alerts.level} = 'critical' or ${alerts.type} like 'solvency-%')`),
      desc(alerts.lastSeenAt),
      desc(alerts.id),
    )
    .limit(limit);
}

export function acknowledgeAlert(
  db: Database,
  { id, chainId, actor }: { id: number; chainId: number; actor: Address },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [updated] = await tx
      .update(alerts)
      .set({ acknowledgedAt: now, acknowledgedBy: actor })
      .where(and(eq(alerts.id, id), isNull(alerts.acknowledgedAt)))
      .returning({ id: alerts.id, type: alerts.type, subject: alerts.subject });
    if (!updated) {
      const [current] = await tx
        .select({ id: alerts.id })
        .from(alerts)
        .where(eq(alerts.id, id));
      return current !== undefined;
    }
    await tx.insert(auditLog).values({
      chainId,
      actor,
      action: 'alert.acknowledge',
      params: updated,
      createdAt: now,
    });
    return true;
  });
}
