import type { IConfigService } from '#/app/config/config';
import { DEFAULT_PROVIDER_SECTION, PROVIDERS_SECTION } from '#/app/kosongConfig/configSection';
import { Error2, ErrorCodes } from '#/errors';
import type { IModelService } from '#/kosong/model/model';
import type { ProvidersSection } from '#/kosong/provider/provider';

/**
 * Why a configured model cannot be dispatched to, or `undefined` when it can.
 * A model is unavailable while the model itself or its provider is switched
 * off in the picker; the configuration stays so it can be switched back on.
 */
export function modelUnavailableReason(
  config: IConfigService,
  models: IModelService,
  model: string,
): string | undefined {
  const id = models.resolveId(model) ?? model;
  const record = models.getEffective?.(id) ?? models.get?.(id);
  if (record === undefined) return undefined;
  if (record.pickerEnabled === false) return `model "${id}" is turned off`;
  const providerId = (record.providerId ?? record.provider ?? config.get<string>(DEFAULT_PROVIDER_SECTION))?.trim();
  if (providerId === undefined || providerId === '') return undefined;
  const providers = config.get<ProvidersSection>(PROVIDERS_SECTION);
  const provider = providers !== undefined && Object.hasOwn(providers, providerId) ? providers[providerId] : undefined;
  if (provider?.enabled === false || provider?.pickerEnabled === false) return `provider "${providerId}" is turned off`;
  return undefined;
}

/** Rejects a subagent model whose provider or entry is switched off, so selection can skip it. */
export function assertSubagentModelAvailable(
  config: IConfigService,
  model: string,
  models?: IModelService,
): void {
  if (models === undefined) return;
  const reason = modelUnavailableReason(config, models, model);
  if (reason === undefined) return;
  const id = models.resolveId(model) ?? model;
  throw new Error2(
    ErrorCodes.CONFIG_INVALID,
    `Subagent model "${id}" is unavailable: ${reason}. Switch it back on or choose another model.`,
    { details: { model: id, unavailable: true } },
  );
}
