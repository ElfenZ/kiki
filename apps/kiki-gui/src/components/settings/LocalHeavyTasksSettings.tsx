import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { localHeavyTasksConfigSchema, type LocalHeavyTasksConfig } from '@kiki/protocol';
import { useI18n } from '../../i18n';
import { useConnection } from '../../state/connection';
import { ConfirmDialog } from '../ConfirmDialog';
import { Hint, Toggle } from '../controls';
import { INPUT, SECONDARY_BUTTON } from '../ui';
import { FORM_LABEL, SettingsDraftFooter } from './SettingsPrimitives';
import { useSavedTick } from './useSavedTick';

interface Draft {
  enabled: boolean;
  limit: string;
  rules: Array<{ workspace_id: string; argv: string }>;
}

function fromConfig(config: LocalHeavyTasksConfig): Draft {
  return {
    enabled: config.enabled,
    limit: String(config.max_concurrent),
    rules: config.rules.map((rule) => ({ ...rule, argv: JSON.stringify(rule.argv) })),
  };
}

function parseArgv(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

export function LocalHeavyTasksSettings() {
  const { client, scopeId } = useConnection();
  const config = useQuery({ queryKey: ['config'], queryFn: () => client.getConfig(), staleTime: 60_000 });
  const setting = config.data?.local_heavy_tasks;
  return setting === undefined ? null : <LocalHeavyTasksEditor key={scopeId} config={setting} />;
}

function LocalHeavyTasksEditor({ config }: { config: LocalHeavyTasksConfig }) {
  const { client, scopeId } = useConnection();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const id = useId();
  const [edited, setEdited] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saved, markSaved] = useSavedTick();
  const workspaces = useQuery({ queryKey: ['local-heavy-task-workspaces', scopeId], queryFn: () => client.listWorkspaceCatalog(), staleTime: 60_000 });
  const baseline = fromConfig(config);
  const draft = edited ?? baseline;
  const validation = localHeavyTasksConfigSchema.safeParse({
    enabled: draft.enabled,
    max_concurrent: /^\d+$/u.test(draft.limit) ? Number(draft.limit) : Number.NaN,
    rules: draft.rules.map((rule) => ({ ...rule, argv: parseArgv(rule.argv) })),
  });
  const limitInvalid = !validation.success && validation.error.issues.some(({ path }) => path[0] === 'max_concurrent');
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);

  const save = async () => {
    setConfirm(false);
    if (!validation.success) return;
    setSaving(true);
    setSaveError(false);
    try {
      const result = await client.patchConfig({ local_heavy_tasks: validation.data });
      queryClient.setQueryData(['config'], result);
      void queryClient.invalidateQueries({ queryKey: ['local-heavy-tasks', scopeId] });
      setEdited(undefined);
      markSaved();
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const edit = (next: Draft) => { setEdited(next); setSaveError(false); };
  const updateRule = (index: number, patch: Partial<Draft['rules'][number]>) => edit({
    ...draft, rules: draft.rules.map((rule, position) => position === index ? { ...rule, ...patch } : rule),
  });
  const workspaceItems = workspaces.data?.items ?? [];

  return <div data-local-heavy-task-settings className="mt-5 space-y-3 border-t border-hairline pt-4">
    <Toggle label={t('localHeavy.title')} layout="row" checked={draft.enabled} disabled={saving}
      onChange={(enabled) => edit({ ...draft, enabled })} />
    <Hint>{t('localHeavy.overview')}</Hint>
    <div className="space-y-1">
      <label htmlFor={`${id}-limit`} className={FORM_LABEL}>{t('localHeavy.limit')}</label>
      <input id={`${id}-limit`} inputMode="numeric" className={`${INPUT} max-w-28`} value={draft.limit}
        disabled={saving} aria-invalid={limitInvalid} aria-describedby={limitInvalid ? `${id}-limit-error` : undefined}
        onChange={(event) => edit({ ...draft, limit: event.target.value })} />
      {limitInvalid ? <p id={`${id}-limit-error`} className="text-[12px] text-danger">{t('localHeavy.limitInvalid')}</p> : null}
    </div>
    <details className="space-y-2">
      <summary className="cursor-pointer rounded text-[13px] text-ink focus-visible:outline-2 focus-visible:outline-selected-ink">{t('localHeavy.rules')}</summary>
      <Hint>{t('localHeavy.matchHelp')}</Hint>
      <ul className="space-y-2">
        {draft.rules.map((rule, index) => {
          const rowId = `${id}-rule-${index}`;
          const argvInvalid = rule.argv !== '' && !validation.success && validation.error.issues.some(({ path }) => path[1] === index && path[2] === 'argv');
          return <li key={rowId} className="flex flex-wrap items-start gap-2 rounded-lg border border-hairline p-2">
            <div className="min-w-0 flex-1 basis-32 space-y-1">
              <label htmlFor={`${rowId}-project`} className={FORM_LABEL}>{t('localHeavy.project')}</label>
              <select id={`${rowId}-project`} value={rule.workspace_id} disabled={saving} className={`${INPUT} w-full`} required
                onChange={(event) => updateRule(index, { workspace_id: event.target.value })}>
                <option value="" disabled>{t('localHeavy.chooseProject')}</option>
                {rule.workspace_id !== '' && !workspaceItems.some(({ id: workspaceId }) => workspaceId === rule.workspace_id)
                  ? <option value={rule.workspace_id}>{rule.workspace_id}</option> : null}
                {workspaceItems.map(({ id: workspaceId, name }) => <option key={workspaceId} value={workspaceId}>{name}</option>)}
              </select>
            </div>
            <div className="min-w-0 flex-[2] basis-40 space-y-1">
              <label htmlFor={`${rowId}-argv`} className={FORM_LABEL}>{t('localHeavy.argv')}</label>
              <input id={`${rowId}-argv`} value={rule.argv} disabled={saving} autoComplete="off" spellCheck={false}
                className={`${INPUT} w-full font-mono`} aria-invalid={argvInvalid} aria-describedby={argvInvalid ? `${rowId}-error` : undefined}
                onChange={(event) => updateRule(index, { argv: event.target.value })} />
              {argvInvalid ? <p id={`${rowId}-error`} className="text-[12px] text-danger">{t('localHeavy.argvInvalid')}</p> : null}
            </div>
            <button type="button" className={`${SECONDARY_BUTTON} self-end`} disabled={saving} onClick={() => edit({
              ...draft, rules: draft.rules.filter((_, position) => position !== index),
            })}>{t('localHeavy.removeRule')}</button>
          </li>;
        })}
      </ul>
      <button type="button" className={SECONDARY_BUTTON} disabled={saving || workspaceItems.length === 0}
        onClick={() => edit({ ...draft, rules: [...draft.rules, { workspace_id: '', argv: '' }] })}>{t('localHeavy.addRule')}</button>
      {workspaces.isError ? <p role="alert" className="text-[12px] text-danger">{t('localHeavy.projectsUnavailable')}</p> : null}
    </details>
    {saveError ? <p role="alert" className="text-[12px] text-danger">{t('localHeavy.saveError')}</p> : null}
    <SettingsDraftFooter id="local-heavy-tasks" dirty={dirty} saving={saving} saved={saved} saveDisabled={!validation.success}
      onSave={() => { if (config.enabled && !draft.enabled) setConfirm(true); else void save(); }}
      onDiscard={() => { setEdited(undefined); setSaveError(false); }} />
    <ConfirmDialog open={confirm} title={t('localHeavy.disableTitle')} body={t('localHeavy.disableHint')}
      confirmLabel={t('localHeavy.disableAction')} onConfirm={() => void save()} onCancel={() => setConfirm(false)} />
  </div>;
}
