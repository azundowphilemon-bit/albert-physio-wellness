/**
 * In-process async mutex keyed by appointment slot ("YYYY-MM-DD|HH:MM").
 * Serializes concurrent booking/rescheduling operations for the same slot so two
 * simultaneous requests cannot both pass the availability check before either writes.
 */
const activeLocks = new Map<string, Promise<void>>();

export async function withSlotLock<T>(slotKey: string, task: () => Promise<T>): Promise<T> {
  const previous = activeLocks.get(slotKey) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });

  const chained = previous.then(() => current);
  activeLocks.set(slotKey, chained);

  await previous;
  try {
    return await task();
  } finally {
    releaseCurrent();
    if (activeLocks.get(slotKey) === chained) {
      activeLocks.delete(slotKey);
    }
  }
}

/**
 * Acquires multiple slot locks in deterministic lexicographical order to avoid deadlocks
 * (used by rescheduling to lock both old and new slots safely).
 */
export async function withSlotLocks<T>(slotKeys: string[], task: () => Promise<T>): Promise<T> {
  const uniqueSorted = Array.from(new Set(slotKeys)).sort();
  if (uniqueSorted.length === 0) return task();
  if (uniqueSorted.length === 1) return withSlotLock(uniqueSorted[0], task);

  const [first, ...rest] = uniqueSorted;
  return withSlotLock(first, () => withSlotLocks(rest, task));
}

/**
 * Short-lived duplicate submission guard for identical patient+slot requests.
 */
const recentSubmissions = new Map<string, number>();
const DUPLICATE_WINDOW_MS = 30_000;

export function claimSubmissionFingerprint(fingerprint: string, nowMs: number = Date.now()): boolean {
  for (const [key, expiresAt] of recentSubmissions.entries()) {
    if (expiresAt <= nowMs) {
      recentSubmissions.delete(key);
    }
  }
  const existingExpiry = recentSubmissions.get(fingerprint);
  if (existingExpiry && existingExpiry > nowMs) {
    return false;
  }
  recentSubmissions.set(fingerprint, nowMs + DUPLICATE_WINDOW_MS);
  return true;
}

export function releaseSubmissionFingerprint(fingerprint: string): void {
  recentSubmissions.delete(fingerprint);
}

export function resetLocksForTesting(): void {
  activeLocks.clear();
  recentSubmissions.clear();
}
