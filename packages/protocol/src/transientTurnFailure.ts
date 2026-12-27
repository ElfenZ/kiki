import type { TranscriptTurn } from '@kiki/transcript';

export type TransientTurnFailure = 'connection_reset' | 'timeout' | 'service_unavailable' | 'empty_response';

export function classifyTransientTurnFailure(error?: string, errorDetails?: string | object): TransientTurnFailure | undefined {
  const details = typeof errorDetails === 'string' ? errorDetails : JSON.stringify(errorDetails);
  const diagnostic = [error, details].filter(Boolean).join('\n')
    .replaceAll(/\b(?:request[_ -]?id|trace[_ -]?id|x-request-id)["']?\s*[:=]\s*["']?[\w.:-]+/gi, '');
  if (/\bupstream_retryable["']?\s*[:=]\s*["']?false\b/i.test(diagnostic)) return undefined;
  const httpStatus = /\b(?:upstream[ _-]?status|status[ _-]?code|http[ _-]?status|status|http)["']?\s*[:=]?\s*["']?(\d{3})\b/i.exec(diagnostic)?.[1];
  if (httpStatus?.startsWith('4')) return undefined;
  if (/\b(?:provider\.(?:auth_error|rate_limit|filtered)|request\.(?:queue_timeout|queue_full|limit_rejected)|config\.invalid|context\.overflow)\b|invalid[_ -]?(?:api[_ -]?key|credentials)|auth(?:entication|orization)[_ -]?error|\bunauthori[sz]ed\b|\bforbidden\b|permission[_ -]?denied|(?:insufficient|exceeded|exhausted)[_ -]?quota|quota[_ -]?(?:exceeded|exhausted)|rate[_ -]?limit|no capacity available|context[_ -]?length[_ -]?exceeded|only thinking content/i.test(diagnostic)) {
    return undefined;
  }
  if (/\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|WSAETIMEDOUT|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT|APITimeoutError|provider\.timeout)\b|(?:connect(?:ion)?|request|upstream|gateway) (?:timed out|timeout)/i.test(diagnostic) || httpStatus === '504' || /^\s*504\b/.test(error ?? '')) {
    return 'timeout';
  }
  if (/\b(?:ECONNRESET|provider\.connection_error|APIConnectionError)\b|connection reset|stream reset|socket hang up|Responses (?:stream|WebSocket) ended before a terminal response event/i.test(diagnostic)) return 'connection_reset';
  if (/\b(?:bad gateway|temporarily unavailable|(?:service|upstream)(?: is)? unavailable)\b/i.test(diagnostic) || httpStatus === '502' || httpStatus === '503' || /^\s*(?:502|503)\b/.test(error ?? '')) {
    return 'service_unavailable';
  }
  if (/\b(?:APIEmptyResponseError|antigravity_empty_response|provider\.empty_response)\b|\bempty response\b|\bended without a final receipt\b/i.test(diagnostic)) {
    return 'empty_response';
  }
  return undefined;
}

const TURN_SETUP_INJECTIONS = new Set([
  'runtime_snapshot', 'memory_authority', 'agents_md', 'capability_delta',
  'permission_mode', 'plan_mode', 'date_change',
]);

/** A built-in setup reminder isn't a later user input or completed work. */
export function isTurnSetupInjection(origin: unknown): boolean {
  return typeof origin === 'object' && origin !== null && 'kind' in origin && origin.kind === 'injection' &&
    (!('ownerPromptId' in origin) || origin.ownerPromptId === undefined) &&
    'variant' in origin && typeof origin.variant === 'string' && TURN_SETUP_INJECTIONS.has(origin.variant);
}

/** Conservative proof for actions that would rewrite the original user turn. */
export function turnHasOnlyOriginalInput(turn: TranscriptTurn): boolean {
  if (turn.origin.kind !== 'user' || turn.stepsPartial === true ||
      turn.contentRefs?.some(ref => ref.path[0] === 'steps') === true) return false;
  const origin = turn.origin.payload;
  if (typeof origin === 'object' && origin !== null && 'kind' in origin && origin.kind === 'shell_command') return false;
  return turn.steps.every(step => step.state !== 'running' && step.frames.every(frame => {
    if (frame.kind === 'tool') return false;
    if (frame.kind !== 'text') return true;
    if (frame.role === 'user') {
      const messageId = frame.delivery?.messageId ?? frame.part?.messageId;
      return frame.taskId === undefined && ((messageId !== undefined && messageId === turn.message?.messageId) || isTurnSetupInjection(frame.origin));
    }
    return frame.text.trim() === '' && (frame.attachmentIds?.length ?? 0) === 0 && frame.resourceLink === undefined &&
      frame.contentRefs?.some(ref => ref.path[0] === 'text' || ref.path[0] === 'attachmentIds' || ref.path[0] === 'resourceLink') !== true;
  }));
}
