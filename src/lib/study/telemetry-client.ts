'use client';

import { del, get, keys, set } from 'idb-keyval';
import type { TelemetryEvent } from '@/types/study';
import { studyClient } from './client';

const QUEUE_PREFIX = 'studentweb-telemetry-';
const queueKey = (attemptId: string) => `${QUEUE_PREFIX}${attemptId}`;
const queueLocks = new Map<string, Promise<void>>();

async function serialized<T>(attemptId: string, operation: () => Promise<T>) {
  const previous = queueLocks.get(attemptId) ?? Promise.resolve();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  queueLocks.set(attemptId, tail);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (queueLocks.get(attemptId) === tail) queueLocks.delete(attemptId);
  }
}

async function storedQueue(attemptId: string) {
  const queue = (await get<TelemetryEvent[]>(queueKey(attemptId))) ?? [];
  return queue.slice().sort((left, right) => left.sequence - right.sequence);
}

export async function readTelemetryQueue(attemptId: string) {
  return storedQueue(attemptId);
}

export async function enqueueTelemetry(attemptId: string, event: TelemetryEvent) {
  return serialized(attemptId, async () => {
    const queue = await storedQueue(attemptId);
    const existing = queue.find((item) => item.eventId === event.eventId || item.sequence === event.sequence);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(event)) {
        throw new Error('Telemetry ID or sequence was reused with different content.');
      }
      return;
    }
    await set(queueKey(attemptId), [...queue, event].sort((left, right) => left.sequence - right.sequence));
  });
}

export async function flushTelemetry(attemptId: string, controlVersion: number) {
  return serialized(attemptId, async () => {
    const queue = await storedQueue(attemptId);
    if (!queue.length) return 0;
    const result = await studyClient.events(attemptId, controlVersion, queue.slice(0, 100));
    const remaining = queue.filter((event) => event.sequence > result.acceptedThrough);
    if (remaining.length) await set(queueKey(attemptId), remaining);
    else await del(queueKey(attemptId));
    return result.acceptedThrough;
  });
}

export async function purgeTelemetryQueue(attemptId: string) {
  return serialized(attemptId, () => del(queueKey(attemptId)));
}

/**
 * Deletes queues of every other attempt. A new attempt makes all earlier ones final
 * (invalid or superseded), so their unsent events must never be sent; this also removes
 * queues whose purge was cut short, for example by closing the tab during invalidation.
 */
export async function purgeOtherTelemetryQueues(currentAttemptId: string) {
  const stored = await keys();
  await Promise.all(stored
    .filter((key): key is string => typeof key === 'string' && key.startsWith(QUEUE_PREFIX)
      && key !== queueKey(currentAttemptId))
    .map((key) => purgeTelemetryQueue(key.slice(QUEUE_PREFIX.length))));
}

/**
 * Sends every queued event, one bounded batch at a time, until the queue is empty.
 * A single `flushTelemetry` sends at most 100 events, so a backlog would otherwise
 * leave the final `video_ended` unsent. Stops after `maxBatches` or when the server
 * accepts nothing from a batch, and returns the highest acknowledged sequence.
 */
export async function flushAllTelemetry(attemptId: string, controlVersion: number, maxBatches = 50) {
  let acknowledged = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const queue = await readTelemetryQueue(attemptId);
    if (!queue.length) return acknowledged;
    const accepted = await flushTelemetry(attemptId, controlVersion);
    if (accepted < queue[0].sequence) throw new Error('Telemetry synchronization made no progress.');
    acknowledged = Math.max(acknowledged, accepted);
  }
  throw new Error('Telemetry backlog exceeded the synchronization limit.');
}
