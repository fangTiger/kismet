import { and, desc, eq, inArray } from 'drizzle-orm';
import type { ReadResponse } from 'kismet-api';
import { getDeployment, toUnixSeconds, type Deployment } from 'kismet-sdk';
import type { Address } from 'viem';
import type { Database } from '../db/client';
import { governanceEvents } from '../db/schema';
import { readScheduleStatus } from '../operations/schedule-status';
import { createPointsEngine } from '../points/engine';

export async function getStatus(
  db: Database,
  deployment: Deployment,
  now = new Date(),
): Promise<ReadResponse<'status'>> {
  const { chainId, addresses } = deployment;
  const controller = addresses.controller.toLowerCase() as Address;
  const name =
    controller === getDeployment('drill').addresses.controller.toLowerCase()
      ? 'drill'
      : 'release';
  const expectedMaxLagSeconds = (name === 'drill' ? 1800 : 900) + 60;
  const staleAfterSeconds = name === 'drill' ? 3600 : 1800;
  const [schedule, pauseEvents, rules] = await Promise.all([
    readScheduleStatus(db, chainId, controller),
    db
      .select({ name: governanceEvents.eventName })
      .from(governanceEvents)
      .where(
        and(
          eq(governanceEvents.chainId, chainId),
          eq(governanceEvents.address, controller),
          inArray(governanceEvents.eventName, ['Paused', 'Unpaused']),
        ),
      )
      .orderBy(
        desc(governanceEvents.blockNumber),
        desc(governanceEvents.transactionIndex),
        desc(governanceEvents.logIndex),
      )
      .limit(1),
    createPointsEngine({ db, deployment }).activeRules(now),
  ]);
  const timestamp = schedule.indexedBlockTimestamp;
  const indexLagSeconds =
    timestamp === null
      ? null
      : Math.max(0, Number(toUnixSeconds(now) - BigInt(timestamp)));

  return {
    ...schedule,
    chainId,
    deployment: name,
    addresses,
    paused: timestamp === null ? null : pauseEvents[0]?.name === 'Paused',
    ruleVersion: rules.version,
    indexLagSeconds,
    expectedMaxLagSeconds,
    staleAfterSeconds,
    stale: indexLagSeconds === null || indexLagSeconds >= staleAfterSeconds,
  };
}
