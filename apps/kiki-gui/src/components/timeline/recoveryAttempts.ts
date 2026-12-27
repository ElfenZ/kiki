import { useCallback, useSyncExternalStore } from 'react';

import { UnconfirmedRecoveryError } from '../../lib/failedRunRecovery';

/**
 * Where one failed run's retry stands. Kept outside the row so a virtualized
 * remount (or a second row for the same run) cannot send it twice.
 */
export type RecoveryAttempt = 'idle' | 'submitting' | 'submitted' | 'stale' | 'unconfirmed' | 'failed';

/** A retry that is under way, accepted, or possibly delivered is not sent again. */
export function isRecoveryLocked(attempt: RecoveryAttempt): boolean {
  return attempt === 'submitting' || attempt === 'submitted' || attempt === 'unconfirmed';
}

const attempts = new Map<string, RecoveryAttempt>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function record(key: string, value: RecoveryAttempt): void {
  attempts.set(key, value);
  for (const listener of listeners) listener();
}

export function resetRecoveryAttempts(): void {
  attempts.clear();
  for (const listener of listeners) listener();
}

/**
 * `submit` reports `'stale'` when nothing was sent. An UnconfirmedRecoveryError
 * means it may have been delivered; any other throw means it was not.
 */
export function useRecoveryAttempt(key: string): {
  readonly attempt: RecoveryAttempt;
  readonly run: (submit: () => unknown) => void;
} {
  const attempt = useSyncExternalStore(subscribe, () => attempts.get(key) ?? 'idle');
  const run = useCallback((submit: () => unknown) => {
    const current = attempts.get(key) ?? 'idle';
    if (isRecoveryLocked(current)) return;
    record(key, 'submitting');
    void new Promise((resolve) => { resolve(submit()); }).then(
      (result) => { record(key, result === 'cancelled' ? 'idle' : result === 'stale' ? 'stale' : 'submitted'); },
      (error: unknown) => { record(key, error instanceof UnconfirmedRecoveryError ? 'unconfirmed' : 'failed'); },
    );
  }, [key]);
  return { attempt, run };
}
