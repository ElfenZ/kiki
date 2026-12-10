import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ModelCatalogItem, ProviderCatalogItem } from '@kiki/protocol';
import { errorText } from '@kiki/session-core/i18n';

import { useI18n } from '../../i18n';
import { pushToast } from '../../lib/toasts';
import { useConnection } from '../../state/connection';
import { Toggle } from '../controls';

type Props =
  | { kind: 'provider'; item: ProviderCatalogItem; readOnly?: boolean; disabled?: boolean }
  | { kind: 'model'; item: ModelCatalogItem; disabled?: boolean };

export function PickerAvailabilityToggle(props: Props) {
  const { item, kind } = props;
  const { client } = useConnection();
  const queryClient = useQueryClient();
  const { t, locale } = useI18n();
  const readOnly = props.kind === 'provider' && props.readOnly === true;
  const mutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      const saved = kind === 'provider'
        ? (await client.updateProvider(item.id, { enabled })).enabled
        : (await client.updateModel(item.id, { enabled })).enabled;
      if (saved !== enabled) throw new Error(t('st.providers.pickerToggleUnsupported'));
      return enabled;
    },
    onSuccess: async (enabled) => {
      const queryKey = [kind === 'provider' ? 'providers' : 'models'];
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<{ items: (ProviderCatalogItem | ModelCatalogItem)[] }>(queryKey, (catalog) =>
        catalog === undefined ? undefined : {
          ...catalog,
          items: catalog.items.map((entry) => entry.id === item.id ? { ...entry, enabled } : entry),
        });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ['generation-entity'] }),
        queryClient.invalidateQueries({ queryKey: ['provider-entity'] }),
        queryClient.invalidateQueries({ queryKey: ['mobile-models'] }),
      ]);
    },
    onError: (error) => {
      pushToast({ tone: 'error', text: t('st.providers.pickerToggleFailed', { detail: errorText(locale, error) }) });
    },
  });
  const label = t(kind === 'provider' ? 'st.providers.pickerProviderToggle' : 'st.providers.pickerModelToggle', {
    name: kind === 'provider' ? props.item.label ?? item.id : props.item.display_name ?? item.id,
  });
  return (
    <span className="shrink-0" title={readOnly ? t('st.providers.pickerPluginReadOnly') : label}>
      <Toggle
        label={label}
        layout="bare"
        checked={mutation.isPending ? mutation.variables : item.enabled !== false}
        disabled={readOnly || props.disabled || mutation.isPending}
        onChange={(enabled) => { mutation.mutate(enabled); }}
        dataAttr={kind === 'provider' ? 'data-provider-picker-toggle' : 'data-model-picker-toggle'}
        dataAttrValue={item.id}
      />
    </span>
  );
}
