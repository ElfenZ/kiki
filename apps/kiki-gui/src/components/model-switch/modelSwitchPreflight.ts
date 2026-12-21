import type { ModelSwitchThinkingPreview } from '@kiki/protocol';

import { formatThinkingEffortWord, type EffortTranslate } from '../../lib/thinkingEffort';

export function formatSwitchThinking(preview: ModelSwitchThinkingPreview, t: EffortTranslate): string {
  return t('modelSwitch.preflight.result', {
    effort: formatThinkingEffortWord(preview.thinking, t),
    source: t(`modelSwitch.preflight.source.${preview.source}`),
  });
}

export function formatSwitchThinkingError(error: unknown, t: EffortTranslate): string {
  const failure = error as {
    reason?: string;
    details?: { thinkingReason?: string; thinkingEffort?: string; supportedEfforts?: string[]; dimension?: string; ruleValues?: string[] };
  } | undefined;
  const details = failure?.details;
  const reason = details?.thinkingReason;
  const effort = details?.thinkingEffort === undefined ? '' : formatThinkingEffortWord(details.thinkingEffort, t);
  const supported = details?.supportedEfforts?.map((level) => formatThinkingEffortWord(level, t)).join(t('modelSwitch.preflight.listSeparator'));
  const choose = supported ? t('modelSwitch.preflight.choose', { supported }) : t('modelSwitch.preflight.chooseWithoutList');
  switch (reason) {
    case 'global_unsupported': return t('modelSwitch.preflight.unsupportedGlobal', { effort, choose });
    case 'unsupported': return t('modelSwitch.preflight.unsupported', { effort, choose });
    case 'global_disabled': return t('modelSwitch.preflight.disabled', { choose });
    case 'global_unset': return t('modelSwitch.preflight.unset', { choose });
    case 'unknown_support': return t('modelSwitch.preflight.unknown', { choose });
    case 'preflight_changed': return t('modelSwitch.preflight.changed');
    case 'agent_unavailable': return t('modelSwitch.preflight.agentUnavailable');
  }
  if (failure?.reason === 'profile.constraint_violation') {
    if (details?.dimension === 'thinking_effort' && details.ruleValues?.length) {
      const allowed = details.ruleValues.map((level) => formatThinkingEffortWord(level, t)).join(t('modelSwitch.preflight.listSeparator'));
      return t('modelSwitch.preflight.policyEffort', { supported: allowed });
    }
    return t('modelSwitch.preflight.policy');
  }
  return error instanceof Error ? error.message : String(error);
}
