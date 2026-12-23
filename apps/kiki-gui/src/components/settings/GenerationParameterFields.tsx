import type { GenerationParametersWire, ModelEntity } from '@kiki/protocol';
import { useI18n } from '../../i18n';
import { SMALL_INPUT } from '../ui';
import { SettingsSelect } from './SettingsPrimitives';

export type ParameterKey = keyof GenerationParametersWire;
export const PARAMETER_KEYS = ['temperature', 'top_p', 'max_completion_tokens', 'thinking_effort', 'service_tier'] as const satisfies readonly ParameterKey[];

function parameterLabel(key: ParameterKey, zh: boolean): string {
  const labels = zh
    ? { temperature: '温度', top_p: 'Top P', max_completion_tokens: '最大生成 token', thinking_effort: '思考模式 / 档位', service_tier: '服务档位' }
    : { temperature: 'Temperature', top_p: 'Top P', max_completion_tokens: 'Max generated tokens', thinking_effort: 'Thinking mode / effort', service_tier: 'Service tier' };
  return labels[key];
}

function parameterValue(value: GenerationParametersWire[ParameterKey], zh: boolean): string {
  if (value === undefined) return '—';
  if (typeof value === 'object') return zh ? 'API 默认' : 'API default';
  return String(value);
}

export function GenerationParameterFields({ scope, id, ownedKeys, draft, effective, sources, supportEfforts, alwaysThinking, saving, change, invalidKey }: {
  scope: 'model' | 'provider';
  id: string;
  ownedKeys: readonly ParameterKey[];
  draft: GenerationParametersWire;
  effective?: GenerationParametersWire;
  sources?: ModelEntity['parameter_sources'];
  supportEfforts?: readonly string[];
  alwaysThinking?: boolean;
  saving: boolean;
  invalidKey?: ParameterKey;
  change: (key: ParameterKey, value: GenerationParametersWire[ParameterKey]) => void;
}) {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  return (
    <>
      {ownedKeys.map((key) => {
        const value = draft[key];
        const mode = value === undefined ? 'inherit' : typeof value === 'object' ? 'api_default' : 'custom';
        const label = parameterLabel(key, zh);
        const canOmit = key === 'temperature' || key === 'top_p' || key === 'service_tier';
        return (
          <div key={key} data-model-detail-field={`generation:${key}`} className={`grid min-w-0 gap-1 ${scope === 'model'
            ? '@min-[35rem]/model-detail:grid-cols-[9rem_8rem_minmax(0,1fr)] @min-[35rem]/model-detail:items-center'
            : 'sm:grid-cols-[9rem_8rem_minmax(0,1fr)] sm:items-center'}`}>
            <label className="text-[11px] font-normal text-ink-soft" htmlFor={`${scope}-${id}-${key}`}>{label}</label>
            <SettingsSelect<'inherit' | 'custom' | 'api_default'>
              variant="form"
              dataAttr="data-param-mode"
              ariaLabel={`${label} ${zh ? '模式' : 'mode'}`}
              value={mode}
              disabled={saving}
              onChange={(next) => {
                change(key, next === 'inherit' ? undefined : next === 'api_default' ? { kind: 'api_default' }
                  : key === 'thinking_effort' ? 'on' : key === 'service_tier' ? 'auto' : key === 'max_completion_tokens' ? 8192 : 0);
              }}
              choices={[
                { value: 'inherit', label: zh ? '继承 / 未设置' : 'Inherit / unset' },
                { value: 'custom', label: zh ? '自定义' : 'Custom' },
                ...(canOmit ? [{ value: 'api_default' as const, label: zh ? 'API 默认（不发送）' : 'API default (omit)' }] : []),
              ]}
            />
            <div>
              {mode === 'custom' && key === 'service_tier' ? (
                <SettingsSelect id={`${scope}-${id}-${key}`} variant="form" mono dataAttr="data-service-tier" ariaLabel={label}
                  value={typeof value === 'string' ? value : 'auto'} disabled={saving}
                  onChange={(next) => { change(key, next as GenerationParametersWire['service_tier']); }}
                  choices={(['auto', 'default', 'flex', 'priority'] as const).map((tier) => ({ value: tier, label: tier }))} />
              ) : mode === 'custom' && key === 'thinking_effort' ? (
                <div className="flex gap-1">
                  <SettingsSelect<'on' | 'off' | 'effort'> variant="form" className="w-auto" dataAttr="data-thinking-choice" ariaLabel={zh ? '思考选择' : 'Thinking choice'}
                    value={value === 'on' || value === 'off' ? value : 'effort'} disabled={saving}
                    onChange={(next) => { change(key, next === 'effort' ? (supportEfforts?.[0] ?? 'high') : next); }}
                    choices={[
                      { value: 'on', label: zh ? '自动' : 'Auto' },
                      ...(alwaysThinking ? [] : [{ value: 'off' as const, label: zh ? '关闭' : 'Off' }]),
                      { value: 'effort', label: zh ? '指定档位' : 'Specific effort' },
                    ]} />
                  {value !== 'on' && value !== 'off' ? <input id={`${scope}-${id}-${key}`} className={SMALL_INPUT} value={typeof value === 'string' ? value : ''}
                    disabled={saving} list={supportEfforts?.length ? `${scope}-${id}-efforts` : undefined}
                    onChange={(event) => { change(key, event.target.value); }} /> : null}
                  {supportEfforts?.length ? <datalist id={`${scope}-${id}-efforts`}>{supportEfforts.map((effort) => <option key={effort} value={effort} />)}</datalist> : null}
                </div>
              ) : mode === 'custom' ? (
                <input id={`${scope}-${id}-${key}`} className={SMALL_INPUT} type="number" min={key === 'max_completion_tokens' ? 1 : 0}
                  max={key === 'top_p' ? 1 : undefined} step={key === 'max_completion_tokens' ? 1 : 'any'} aria-invalid={invalidKey === key || undefined}
                  value={typeof value === 'number' && Number.isFinite(value) ? value : ''} disabled={saving}
                  onChange={(event) => { change(key, event.target.value === '' ? Number.NaN : Number(event.target.value)); }} />
              ) : null}
              {scope === 'model' ? <p className="text-[11px] text-ink-faint">
                {zh ? '生效' : 'Effective'}: {parameterValue(effective?.[key], zh)} · {sources?.[key] ?? (zh ? '适配器 / API 默认' : 'adapter / API default')}
              </p> : null}
            </div>
          </div>
        );
      })}
    </>
  );
}
