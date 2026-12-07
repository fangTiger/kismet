import { and, eq, exists, isNull, lte, sql } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '../db/client';
import { invitations, trades } from '../db/schema';

export function predatingInvitationTrade(db: Database) {
  return db
    .select({ present: sql`1` })
    .from(trades)
    .where(
      and(
        eq(trades.chainId, invitations.chainId),
        eq(trades.user, invitations.invitee),
        lte(trades.blockNumber, invitations.bindingBlock),
      ),
    );
}

export async function invalidatePredatingInvitations(
  tx: DatabaseTransaction,
  chainId: number,
) {
  await tx
    .update(invitations)
    .set({ invalidatedAt: new Date() })
    .where(
      and(
        eq(invitations.chainId, chainId),
        isNull(invitations.invalidatedAt),
        exists(predatingInvitationTrade(tx)),
      ),
    );
}
