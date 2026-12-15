import { useI18n } from '../../i18n';
import { INPUT } from '../ui';
import { SettingHelp } from './SettingHelp';
import { FORM_LABEL } from './SettingsPrimitives';

export function ModelBillingField({ id, value, disabled, onChange }: {
  id: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <label className={`${FORM_LABEL} block min-w-0 sm:col-span-2`} data-model-pricing-model={id}>
      <span className="inline-flex items-center gap-1.5">
        {t('usage.pricing.billingModel')}
        <SettingHelp>{t('st.models.pricingModelHelp')}</SettingHelp>
      </span>
      <input className={`${INPUT} mt-1 font-mono font-normal`}
        aria-label={t('st.models.pricingModelAria', { model: id })} value={value} disabled={disabled}
        spellCheck={false} placeholder={t('st.models.pricingModelPlaceholder')} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}
