import { useCallback, useSyncExternalStore } from 'react';

import { FailedRunSwitchError, UnconfirmedRecoveryError } from '../../lib/failedRunRecovery';

/**
 * Where one failed run's retry stands. Kept outside the row so a virtualized
 * remount (or a second row for the same run) cannot send it twice.
 *
 * `stale`, `busy`, `unverified`, `failed` and `switch-unconfirmed` all mean the
 * retry was certainly not sent; only `unconfirmed` means it may have been.
 */
export type RecoveryAttempt =
  | 'idle' | 'submitting' | 'submitted' | 'stale' | 'busy' | 'unverified'
  | 'unconfirmed' | 'switch-unconfirmed' | 'failed';

/** A retry that is under way, accepted, or possibly delivered is not sent again. */
export function isRecoveryLocked(attempt: RecoveryAttempt): boolean {
  return attempt === 'submitting' || attempt === 'submitted' || attempt === 'unconfirmed';
}

/** Why the retry was held back after the model had already been switched. */
export function heldAfterSwitch(error: unknown): 'stale' | 'busy' | 'unverified' | undefined {
  if (!(error instanceof FailedRunSwitchError) || error.reason !== 'afterSwitch') return undefined;
  const reason = (error.cause as { readonly reason?: unknown } | undefined)?.reason;
  return reason === 'stale' || reason === 'busy' || reason === 'unverified' ? reason : undefined;
}

function attemptOfResult(result: unknown): RecoveryAttempt {
  if (result === 'cancelled') return 'idle';
  return result === 'submitted' || result === 'stale' || result === 'busy' || result === 'unverified' ? result : 'failed';
}

function attemptOfError(error: unknown, switching: boolean): RecoveryAttempt {
  if (!(error instanceof UnconfirmedRecoveryError)) return heldAfterSwitch(error) ?? 'failed';
  // A retry that follows a switch is only sent once the switch is confirmed, and
  // is then reported with an afterSwitch cause. Without one, only the switch is in doubt.
  return switching && !(error.cause instanceof FailedRunSwitchError) ? 'switch-unconfirmed' : 'unconfirmed';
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
 * `submit` resolves to what happened to the retry. An UnconfirmedRecoveryError
 * means it may have been delivered; any other throw means it was not.
 * `switching` marks a submit that changes the model before retrying.
 */
export function useRecoveryAttempt(key: string): {
  readonly attempt: RecoveryAttempt;
  readonly run: (submit: () => unknown, options?: { readonly switching?: boolean }) => void;
} {
  const attempt = useSyncExternalStore(subscribe, () => attempts.get(key) ?? 'idle');
  const run = useCallback((submit: () => unknown, options?: { readonly switching?: boolean }) => {
    const current = attempts.get(key) ?? 'idle';
    if (isRecoveryLocked(current)) return;
    record(key, 'submitting');
    void new Promise((resolve) => { resolve(submit()); }).then(
      (result) => { record(key, attemptOfResult(result)); },
      (error: unknown) => { record(key, attemptOfError(error, options?.switching === true)); },
    );
  }, [key]);
  return { attempt, run };
}
