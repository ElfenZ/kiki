/**
 * The retries on a subagent run that failed for a transient upstream reason:
 * 【重试】 resumes that same agent, 【切换模型重试】 first changes that agent's
 * model. A run is offered on exactly one row, the end row when the page has one
 * and otherwise its dispatch card. On narrow screens both buttons wrap under
 * the row so its name and ending stay readable.
 */

import { createContext, useContext, type ReactNode } from 'react';

import { useI18n } from '../../i18n';
import {
  canRecoverFailedSubagentRun,
  recoverFailedSubagentRun,
} from '../../lib/failedRunRecovery';
import { useMediaQuery } from '../../lib/layoutHooks';
import { isRecoveryLocked, useRecoveryAttempt, type RecoveryAttempt } from './recoveryAttempts';
import type { SwitchModelRetryRequest } from './SwitchModelRetry';

interface RecoveryTask {
  readonly id: string;
  readonly agent_id?: string;
  readonly status: string;
  readonly started_at?: string;
}

export interface SubagentRecoveryScope {
  readonly client: Parameters<typeof recoverFailedSubagentRun>[0];
  readonly sessionId: string;
  readonly agentId: string;
  readonly tasks: readonly RecoveryTask[];
  /** Task and dispatch-card ids whose end row is on the page. */
  readonly endedRuns: ReadonlySet<string>;
  /** Agents working right now, with or without a task. */
  readonly liveAgents: ReadonlySet<string>;
  /** Absent where no model can be changed from this page. */
  readonly switchModel?: {
    readonly supports: (agentId: string) => boolean;
    readonly open: (request: SwitchModelRetryRequest) => void;
  };
}

/** Absent on read-only surfaces: no row there offers a retry. */
export const SubagentRecoveryContext = createContext<SubagentRecoveryScope | undefined>(undefined);

/** Every run that already has its own end row, however deeply it is folded. */
export function collectEndedRuns(nodes: readonly unknown[], into = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node === undefined) continue;
    const entry = node as { kind?: string; taskId?: string; dispatchCardId?: string; member?: unknown; members?: readonly unknown[] };
    if (entry.kind === 'history-fold-member') {
      collectEndedRuns([entry.member], into);
    } else if (entry.kind === 'subagent-ended') {
      if (entry.taskId !== undefined) into.add(entry.taskId);
      if (entry.dispatchCardId !== undefined) into.add(entry.dispatchCardId);
    } else if (entry.members !== undefined) {
      collectEndedRuns(entry.members, into);
    }
  }
  return into;
}

/** A newer or still running task of the same agent means this run is history. */
function runIsStillOpen(tasks: readonly RecoveryTask[], agentId: string, taskId: string): boolean {
  const own = tasks.find((task) => task.id === taskId);
  return !tasks.some((task) =>
    task.agent_id === agentId &&
    (task.status === 'running' ||
      (task.id !== taskId && own?.started_at !== undefined && (task.started_at ?? '') > own.started_at)),
  );
}

const RECOVERY_NOTE_KEY = {
  stale: 'transcript.retry.stale',
  busy: 'transcript.retry.busy',
  unverified: 'transcript.retry.unverified',
  unconfirmed: 'transcript.retry.unconfirmed',
  'switch-unconfirmed': 'transcript.retry.switchUnconfirmed',
  failed: 'transcript.retry.failed',
} as const satisfies Record<Exclude<RecoveryAttempt, 'idle' | 'submitting' | 'submitted'>, string>;

export function useRecoveryNote(attempt: RecoveryAttempt): string | undefined {
  const { t } = useI18n();
  return attempt === 'idle' || attempt === 'submitting' || attempt === 'submitted'
    ? undefined
    : t(RECOVERY_NOTE_KEY[attempt]);
}

const BUTTON_BASE =
  'inline-flex min-h-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] border px-2.5 text-[13px] leading-[20px] font-normal transition-colors duration-[var(--kiki-motion-quick)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-selected-ink disabled:cursor-default disabled:opacity-55 pointer-coarse:min-h-11 pointer-coarse:px-3';
const BUTTON = `${BUTTON_BASE} border-hairline-strong bg-ink/[0.06] text-ink hover:bg-ink/[0.11]`;
const QUIET_BUTTON = `${BUTTON_BASE} border-hairline bg-paper text-ink-soft hover:border-hairline-strong hover:bg-ink/[0.04] hover:text-ink`;

export function useSubagentRecovery(run: {
  readonly agentId: string;
  readonly taskId: string | undefined;
  readonly name: string;
  readonly ownerAgentId?: string;
  readonly failed: boolean;
  readonly error: string | undefined;
}): {
  /** The buttons beside the row, where there is room for them. */
  readonly inline: ReactNode;
  /** The wrapped buttons of a narrow screen, then what happened to the last send. */
  readonly below: ReactNode;
  /** A narrow row that carries retries gives up its run time, so how it ended stays readable. */
  readonly crowded: boolean;
} {
  const { t, locale } = useI18n();
  const scope = useContext(SubagentRecoveryContext);
  const narrow = useMediaQuery('(max-width: 639px)');
  const lockKey = `subagent:${scope?.sessionId ?? ''}:${run.agentId}:${run.taskId ?? ''}`;
  const { attempt, run: submitOnce } = useRecoveryAttempt(lockKey);
  const note = useRecoveryNote(attempt);
  const noteRow = note === undefined ? null : (
    <p role="status" data-subagent-retry-note={attempt} className="pl-4 text-[12px] leading-5 text-amber-ink">
      {note}
    </p>
  );
  if (scope === undefined || !run.failed || run.taskId === undefined || run.taskId === '') {
    return { inline: null, below: null, crowded: false };
  }
  const target = {
    sessionId: scope.sessionId,
    ownerAgentId: run.ownerAgentId ?? scope.agentId,
    agentId: run.agentId,
    taskId: run.taskId,
  };
  const offered = !scope.liveAgents.has(run.agentId) &&
    runIsStillOpen(scope.tasks, run.agentId, run.taskId) &&
    canRecoverFailedSubagentRun(target, run.error);
  if (!offered) return { inline: null, below: noteRow, crowded: false };
  const sending = attempt === 'submitting';
  const sent = attempt === 'submitted';
  const label = sending
    ? t('transcript.retry.submitting')
    : sent ? t('transcript.retry.submitted') : t('transcript.error.retry');
  const switchModel = scope.switchModel?.supports(run.agentId) === true ? scope.switchModel : undefined;
  const buttons = (
    <>
      <button
        type="button"
        data-subagent-run-retry={run.agentId}
        disabled={isRecoveryLocked(attempt)}
        aria-busy={sending || undefined}
        aria-label={`${label} · ${run.name}`}
        title={t('transcript.retry.agentTitle')}
        onClick={() => { submitOnce(() => recoverFailedSubagentRun(scope.client, { ...target, locale })); }}
        className={BUTTON}
      >
        {label}
      </button>
      {switchModel === undefined ? null : (
        <button
          type="button"
          data-subagent-switch-retry={run.agentId}
          disabled={isRecoveryLocked(attempt)}
          aria-label={`${t('transcript.retry.switchModel')} · ${run.name}`}
          title={t('transcript.retry.switchModelTitle')}
          onClick={(event) => {
            switchModel.open({
              key: lockKey,
              sessionId: target.sessionId,
              agentId: target.agentId,
              target: { kind: 'subagent', ...target, locale },
              anchor: event.currentTarget,
            });
          }}
          className={QUIET_BUTTON}
        >
          {t('transcript.retry.switchModel')}
        </button>
      )}
    </>
  );
  return {
    crowded: narrow,
    inline: narrow ? null : <span className="flex shrink-0 items-center gap-1.5">{buttons}</span>,
    below: (
      <>
        {narrow ? <div data-subagent-retry-actions className="flex flex-wrap gap-2 py-1 pl-[26px]">{buttons}</div> : null}
        {noteRow}
      </>
    ),
  };
}
