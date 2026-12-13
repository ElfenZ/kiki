import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { ModelCatalogItem, ProviderCatalogItem } from '@kiki/protocol';
import { errorText } from '@kiki/session-core/i18n';
import { DECISION_CONNECTION_PARAM, decisionProtocolOf, isDecisionConnection } from '@kiki/session-core/settings';

import { useI18n } from '../../i18n';
import { compareProviderOrder } from '../../lib/providerOrder';
import { useModelSpecs } from '../../lib/useModelSpecs';
import { useConnection } from '../../state/connection';
import { AccountSignIn, OAUTH_METHODS_QUERY_KEY } from '../AccountSignIn';
import { accountState, accountStateKey } from '../accountSignInState';
import { Hint } from '../controls';
import { ProviderDialog, ProviderDialogActions } from '../ProviderDialog';
import { useGuardedNavigate } from '../dirtyGuard';
import { ModelConnectCard } from '../firstRun/ModelConnectCard';
import { DisclosureChevron, Icon } from '../icons';
import { NewProviderWizard, PROVIDER_HEALTH_QUERY_KEY, ProviderEditor } from '../ProviderFields';
import { connectionKind, isLocalBaseUrl, vendorLabelFor, type ConnectionKind } from '../providerPresets';
import { SECONDARY_BUTTON } from '../ui';
import { useOAuthFlow } from '../useOAuthFlow';
import { DecisionConnectionEditor } from './DecisionConnections';
import { connectionNeedsAttention } from './DefaultModelBar';
import { ExternalEnginesList, ExternalEnginesVisibilitySwitch } from './ExternalEnginesSection';
import { ListBody, ListEmpty, ListToolbar, useListView, type ListFilterSpec } from './list';
import { ADVANCED_MODEL_QUERY_PARAM, MODEL_QUERY_PARAM, ModelDetailSplit, ModelMaintenance } from './ModelsSection';
import { PickerAvailabilityToggle } from './PickerAvailabilityToggle';
import { PluginProviderRow, pluginProviderPanelHref } from './PluginProviderRow';
import { SectionCard, SettingsCardMountContext } from './SectionCard';
import { SettingsLoadFailure, SettingsLoading, TEXT_BUTTON } from './SettingsPrimitives';

const KIND_ORDER: readonly ConnectionKind[] = ['api', 'account', 'plugin', 'local', 'decision'];
const EMPTY_MODELS: readonly ModelCatalogItem[] = [];

export function OAuthAccountCard({
  configuredProviderIds,
  onAccountChanged,
  showHint = true,
  children,
}: {
  configuredProviderIds: ReadonlySet<string>;
  onAccountChanged: () => Promise<void> | void;
  showHint?: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <SectionCard id="st-card-auth" title={t('st.providers.zone1.title')}>
      <div className="space-y-3">
        {showHint ? (
          <p className="max-w-[62ch] text-[13px] leading-5 text-ink-soft">
            {t('st.providers.zone1.hint')}
          </p>
        ) : null}
        {children}
        <AccountSignIn
          configuredProviderIds={configuredProviderIds}
          onChanged={onAccountChanged}
        />
      </div>
    </SectionCard>
  );
}

/**
 * Connections tab: Needs attention (only when something needs it), one unified
 * Connections list (chat, local, account, and standalone decision services),
 * and the Command-line agents fold.
 */
export function ProvidersSection() {
  const { client } = useConnection();
  const { t, locale, time } = useI18n();
  const { hash, search, pathname, key: locationKey } = useLocation();
  const navigate = useNavigate();
  const navigateGuarded = useGuardedNavigate();
  const specs = useModelSpecs(true);
  const params = new URLSearchParams(search);
  const requestedModel = params.get(MODEL_QUERY_PARAM);
  const requestedAdvancedModel = params.get(ADVANCED_MODEL_QUERY_PARAM);
  const requestedEngine = params.get('engine');
  const requestedDecision = params.get(DECISION_CONNECTION_PARAM);
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<{ provider: ProviderCatalogItem; focusKey?: boolean; initialModelId?: string; linkKey?: string }>();
  const [focusKeyRequest, setFocusKeyRequest] = useState<{ providerId: string; nonce: number } | null>(null);
  const [openRowRequest, setOpenRowRequest] = useState<string | null>(null);

  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: () => client.listProviders(), staleTime: 10_000 });
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: () => client.listModels(), staleTime: 10_000 });
  const methodsQuery = useQuery({ queryKey: OAUTH_METHODS_QUERY_KEY, queryFn: () => client.listOAuthMethods(), staleTime: 10_000 });

  const refreshProviderData = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['providers'] }),
      queryClient.invalidateQueries({ queryKey: ['models'] }),
      queryClient.invalidateQueries({ queryKey: ['mobile-models'] }),
      queryClient.invalidateQueries({ queryKey: ['generation-entity'] }),
      queryClient.invalidateQueries({ queryKey: ['provider-entity'] }),
      queryClient.invalidateQueries({ queryKey: ['auth'] }),
      queryClient.invalidateQueries({ queryKey: ['config'] }),
      queryClient.invalidateQueries({ queryKey: OAUTH_METHODS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: PROVIDER_HEALTH_QUERY_KEY }),
    ]);
  }, [queryClient]);

  const oauthFlow = useOAuthFlow(refreshProviderData);

  const allProviders = providersQuery.data?.items ?? [];

  const chatProviders = useMemo(() => allProviders.filter((provider) => !isDecisionConnection(provider)), [allProviders]);
  const allProviderIds = useMemo(() => new Set(allProviders.map((provider) => provider.id)), [allProviders]);
  const chatProviderIds = useMemo(() => new Set(chatProviders.map((provider) => provider.id)), [chatProviders]);
  const methods = methodsQuery.data ?? [];
  const accountProviders = useMemo(() => new Set(methods.map((method) => method.provider)), [methods]);

  const methodByProvider = useMemo(() => {
    const map = new Map<string, (typeof methods)[number]>();
    for (const method of methods) map.set(method.provider, method);
    return map;
  }, [methods]);
  const methodFor = useCallback(
    (providerId: string) => methodByProvider.get(providerId),
    [methodByProvider],
  );
  const modelsByProvider = useMemo(() => {
    const map = new Map<string, ModelCatalogItem[]>();
    const items = modelsQuery.data?.items ?? EMPTY_MODELS;
    for (let i = 0; i < items.length; i += 1) {
      const model = items[i]!;
      const bucket = map.get(model.provider_id);
      if (bucket !== undefined) bucket.push(model);
      else map.set(model.provider_id, [model]);
    }
    return map;
  }, [modelsQuery.data]);
  const modelCount = (providerId: string) => modelsByProvider.get(providerId)?.length ?? 0;
  const empty = providersQuery.isSuccess && allProviders.length === 0;

  const nameOf = useCallback((provider: ProviderCatalogItem) => provider.label ?? methodFor(provider.id)?.label
    ?? (isDecisionConnection(provider) ? provider.id : vendorLabelFor(provider.base_url) ?? provider.id), [methodFor]);
  const providerItems = useMemo(() => allProviders.toSorted((a, b) => compareProviderOrder(
    { name: nameOf(a), enabled: a.enabled !== false, id: a.id },
    { name: nameOf(b), enabled: b.enabled !== false, id: b.id },
  )), [allProviders, nameOf]);
  const attentionItems = useMemo(
    () => providerItems.filter((provider) => connectionNeedsAttention(provider, methodFor(provider.id))),
    [providerItems, methodFor],
  );
  const health = useQuery({ queryKey: PROVIDER_HEALTH_QUERY_KEY, queryFn: () => client.listProviderHealth(),
    enabled: typeof client.listProviderHealth === 'function', staleTime: 30_000, retry: false });
  const discovered = useQuery({ queryKey: ['discovered-models'], queryFn: () => client.listDiscoveredModels(),
    enabled: typeof client.listDiscoveredModels === 'function', staleTime: 30_000, retry: false });

  const keyOf = useCallback((provider: ProviderCatalogItem) => provider.id, []);
  const textOf = useCallback(
    (provider: ProviderCatalogItem) => [
      provider.id, provider.label, provider.plugin?.plugin_id, methodFor(provider.id)?.label, provider.base_url, provider.default_model,
      decisionProtocolOf(provider),
      ...(modelsByProvider.get(provider.id) ?? EMPTY_MODELS)
        .flatMap((model) => [model.id, model.remote_id, model.display_name]),
    ],
    [methodFor, modelsByProvider],
  );
  const filters = useMemo<readonly ListFilterSpec<ProviderCatalogItem>[]>(() => [
    ...KIND_ORDER.map((kind) => ({
      id: kind, label: t(`st.connections.kind.${kind}`),
      test: (provider: ProviderCatalogItem) => connectionKind(provider, accountProviders) === kind,
    })),
    {
      id: 'attention', label: t('st.connections.filter.attention'), tone: 'attention' as const,
      test: (provider: ProviderCatalogItem) => connectionNeedsAttention(provider, methodFor(provider.id)),
    },
  ], [t, accountProviders, methodFor]);
  const sorts = [] as const;
  const view = useListView({ listId: 'connections', items: providerItems, keyOf, textOf, filters, sorts });

  const renderProvider = (provider: ProviderCatalogItem) => {
    if (provider.plugin !== undefined) {
      const providerModels = modelsByProvider.get(provider.id) ?? EMPTY_MODELS;
      const modelRequested = requestedModel !== null
        && providerModels.some((model) => model.id === requestedModel);
      return (
        <PluginProviderRow
          provider={provider}
          plugin={provider.plugin}
          models={providerModels}
          defaultOpen={modelRequested || openRowRequest === provider.id}
          density={view.density}
        />
      );
    }
    if (isDecisionConnection(provider)) {
      return (
        <DecisionConnectionEditor
          provider={provider}
          density={view.density}
          defaultOpen={requestedDecision === provider.id || openRowRequest === provider.id}
          openFocusKeySignal={focusKeyRequest?.providerId === provider.id ? focusKeyRequest.nonce : 0}
          onChanged={refreshProviderData}
        />
      );
    }
    const method = methodFor(provider.id);
    const checked = health.data?.items.find((item) => item.provider_id === provider.id);
    const discoveryFailed = discovered.data?.items.find((item) => item.provider_id === provider.id)?.failure_reason !== undefined;
    const account = method === undefined ? undefined : accountState(method, undefined);
    const needsKey = method === undefined && !isLocalBaseUrl(provider.base_url) && !provider.has_api_key && provider.api_key_env === undefined;
    const setup = provider.status === 'unconfigured' || needsKey;
    const failed = checked === undefined ? provider.status === 'error' || discoveryFailed : !checked.ok;
    const tone = (account === undefined && failed) || account?.state === 'failed' ? 'error'
      : (account === undefined && setup) || account?.state === 'signIn' || account?.state === 'reconnect' ? 'setup' : 'ok';
    const status = account === undefined
      ? t(setup ? (needsKey ? 'st.connections.statusNeedsKey' : 'st.connections.statusSetup')
        : failed ? 'st.connections.statusError' : 'st.connections.statusOk')
      : t(accountStateKey(account));
    return (
      <div data-connection-row={provider.id} data-connection-kind={connectionKind(provider, accountProviders)} data-connection-health={tone}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <span className="min-w-0 flex-1 break-words text-[13px] text-ink">{nameOf(provider)}</span>
        <span data-connection-status={tone} className={`shrink-0 text-[12px] ${tone === 'error' ? 'text-danger' : tone === 'setup' ? 'text-amber-ink' : 'text-ink-soft'}`}>{status}</span>
        <span className="shrink-0 text-[12px] text-ink-faint">{t('st.connections.modelCount', { count: modelCount(provider.id) })}</span>
        <PickerAvailabilityToggle kind="provider" item={provider} />
        <button type="button" className={SECONDARY_BUTTON} data-provider-manage={provider.id}
          aria-label={t('st.connections.manageName', { name: nameOf(provider) })} onClick={() => setEditor({ provider })}>
          {t('st.connections.manage')}
        </button>
      </div>
    );
  };

  const linkedModel = requestedModel === null ? undefined : modelsQuery.data?.items.find((model) => model.id === requestedModel);
  const linkedProvider = linkedModel === undefined ? undefined : chatProviders.find((provider) => provider.id === linkedModel.provider_id);
  const editorForLocation = editor?.linkKey === undefined || editor.linkKey === locationKey ? editor : undefined;
  const linkedTarget = linkedProvider !== undefined && linkedProvider.plugin === undefined ? linkedProvider : undefined;
  const editorTarget = editorForLocation ?? (linkedTarget === undefined ? undefined : {
    provider: linkedTarget, initialModelId: linkedModel?.id, linkKey: locationKey,
  });
  const editing = requestedAdvancedModel === null && editorTarget !== undefined
    ? chatProviders.find((provider) => provider.id === editorTarget.provider.id) ?? editorTarget.provider
    : undefined;
  useEffect(() => {
    if (editorForLocation === undefined && linkedTarget !== undefined) {
      setEditor({ provider: linkedTarget, initialModelId: linkedModel?.id, linkKey: locationKey });
    }
  }, [editorForLocation, linkedTarget, linkedModel?.id, locationKey]);
  const changeModelParam = (name?: string, id?: string) => {
    const next = new URLSearchParams(search);
    next.delete(MODEL_QUERY_PARAM);
    next.delete(ADVANCED_MODEL_QUERY_PARAM);
    if (name !== undefined && id !== undefined) next.set(name, id);
    const value = next.toString();
    return { pathname, hash, search: value === '' ? '' : `?${value}` };
  };
  const closeEditor = () => {
    setEditor(undefined);
    if (requestedModel !== null) void navigate(changeModelParam(), { replace: true });
  };
  useEffect(() => {
    if (requestedModel === null || !providersQuery.isSuccess || !modelsQuery.isSuccess || linkedProvider !== undefined || editorForLocation !== undefined) return;
    void navigate(changeModelParam(), { replace: true });
  }, [requestedModel, providersQuery.isSuccess, modelsQuery.isSuccess, linkedProvider, editorForLocation]);

  const [adding, setAdding] = useState(false);
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [catalogSelection, setCatalogSelection] = useState<Parameters<typeof NewProviderWizard>[0]['initialCatalog']>();
  const [linkClosed, setLinkClosed] = useState<string | null>(null);
  const decisionAddHash = hash === '#decision-connection-add';
  const wanted = hash === '#st-card-auth' || hash === '#st-card-providers-add' || decisionAddHash;
  const linked = wanted && linkClosed !== locationKey;
  useEffect(() => { if (requestedAdvancedModel !== null) setEditor(undefined); }, [requestedAdvancedModel]);
  const addOpen = adding || customFormOpen || linked;
  const closeAdd = () => {
    setAdding(false);
    setCustomFormOpen(false);
    setCatalogSelection(undefined);
    setLinkClosed(locationKey);
  };
  const openAdd = () => {
    setCustomFormOpen(false);
    setCatalogSelection(undefined);
    setAdding(true);
  };

  const enginesLinked = hash === '#st-card-engines' || requestedEngine !== null;
  const [enginesOpen, setEnginesOpen] = useState(enginesLinked);
  useEffect(() => { if (enginesLinked) setEnginesOpen(true); }, [enginesLinked]);

  const onCardMount = useContext(SettingsCardMountContext);
  useEffect(() => {
    if (addOpen && hash === '#st-card-auth') onCardMount?.('st-card-auth');
    if (addOpen && (hash === '#st-card-providers-add' || decisionAddHash)) onCardMount?.('st-card-providers-add');
  }, [addOpen, hash, decisionAddHash, onCardMount]);

  const prepareCatalog = (item: NonNullable<typeof catalogSelection>['item'], apiKey: string) => {
    setCatalogSelection({ item, apiKey });
    setCustomFormOpen(true);
  };
  const custom = customFormOpen || (decisionAddHash && linked);
  const addContent = custom ? (
    <NewProviderWizard
      key={decisionAddHash && linked ? 'decision-add' : 'custom'}
      initialMethod="api"
      initialCatalog={catalogSelection}
      initialDecisionPreset={decisionAddHash && linked ? 'openai_decisions' : undefined}
      configuredIds={allProviderIds}
      onSaved={async () => { await refreshProviderData(); closeAdd(); }}
      onAccountChanged={refreshProviderData}
    />
  ) : (
    <>
    <ModelConnectCard
      key={hash === '#st-card-auth' ? 'account' : 'lanes'}
      surface="settings"
      initialLane={hash === '#st-card-auth' ? 'account' : null}
      configuredProviderIds={chatProviderIds}
      onConnected={() => {
        void refreshProviderData().then(() => { if (!empty) closeAdd(); });
      }}
      onOpenCustomForm={() => { setCustomFormOpen(true); }}
      onPrepareCatalog={prepareCatalog}
    />
    <ProviderDialogActions />
    </>
  );

  const addButton = !empty ? (
    <button
      type="button"
      data-add-connection
      className={`${SECONDARY_BUTTON} inline-flex items-center gap-1.5`}
      onClick={openAdd}
    >
      <Icon name="plus" size={12} />
      {t('st.connections.add')}
    </button>
  ) : undefined;

  const findConnectionRow = (providerId: string): HTMLDetailsElement | null =>
    [...document.querySelectorAll<HTMLDetailsElement>('[data-connection-row]')]
      .find((row) => row.dataset['connectionRow'] === providerId) ?? null;

  const openProviderKeyField = (providerId: string) => {
    const provider = chatProviders.find((item) => item.id === providerId);
    if (provider !== undefined) { setEditor({ provider, focusKey: true }); return; }
    if (view.narrowed && !view.visible.some((item) => item.id === providerId)) {
      view.clear();
    }
    setOpenRowRequest(providerId);
    setFocusKeyRequest((current) => ({ providerId, nonce: (current?.nonce ?? 0) + 1 }));
    requestAnimationFrame(() => {
      findConnectionRow(providerId)?.scrollIntoView?.({ block: 'nearest' });
    });
  };

  const openProviderRow = (providerId: string) => {
    const provider = chatProviders.find((item) => item.id === providerId);
    if (provider !== undefined) { setEditor({ provider }); return; }
    if (view.narrowed && !view.visible.some((item) => item.id === providerId)) {
      view.clear();
    }
    setOpenRowRequest(providerId);
    requestAnimationFrame(() => {
      const row = findConnectionRow(providerId);
      if (row !== null) {
        row.open = true;
        row.scrollIntoView?.({ block: 'nearest' });
      }
    });
  };

  const page = (
    <div className="space-y-6">
      {attentionItems.length > 0 ? (
        <section
          data-connections-attention
          aria-label={t('st.nav.needsAttention')}
          className="space-y-1.5"
        >
          <p className="text-[13px] leading-5 font-normal text-amber-ink">{t('st.nav.needsAttention')}</p>
          <ul className="divide-y divide-hairline border-y border-hairline">
            {attentionItems.map((provider) => {
              const method = methodFor(provider.id);
              const pluginInfo = provider.plugin;
              const kind = connectionKind(provider, accountProviders);
              const count = modelCount(provider.id) || pluginInfo?.model_count || 0;
              const isDecision = kind === 'decision';
              const envMissing = isDecision && provider.api_key_env !== undefined && !provider.has_api_key;
              const needsDecisionModel = isDecision && (provider.default_model ?? '') === '';
              const needsKey = pluginInfo === undefined && kind === 'api' && !isLocalBaseUrl(provider.base_url)
                && !provider.has_api_key && provider.api_key_env === undefined;
              const accountFacts = method === undefined ? null : accountState(method, undefined);
              const statusWord = pluginInfo !== undefined
                ? (pluginInfo.readiness === 'auth_required'
                    ? t('st.connections.plugin.authRequired')
                    : (pluginInfo.status_text ?? t('st.connections.statusError')))
                : accountFacts !== null
                  ? t(accountStateKey(accountFacts))
                  : provider.status === 'error'
                    ? t('st.connections.statusError')
                    : envMissing
                      ? t('st.decision.status.envMissing', { name: provider.api_key_env ?? '' })
                      : needsDecisionModel
                        ? t('st.decision.status.needsModel')
                        : needsKey
                          ? t('st.connections.statusNeedsKey')
                          : t('st.connections.statusSetup');
              const displayName = provider.label ?? method?.label ?? (isDecision ? provider.id : vendorLabelFor(provider.base_url) ?? provider.id);

              return (
                <li
                  key={provider.id}
                  data-attention-row={provider.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="text-[13px] leading-5 font-normal text-ink">{displayName}</span>
                    <span className="ml-2 text-[12px] leading-4 text-ink-faint">
                      {t(`st.connections.kind.${kind}`)}
                      {isDecision ? '' : ` · ${t('st.connections.modelCount', { count })}`}
                    </span>
                  </span>
                  <span className={`shrink-0 text-[12px] leading-4 ${provider.status === 'error' ? 'text-danger' : 'text-amber-ink'}`}>
                    {statusWord}
                  </span>
                  {pluginInfo !== undefined ? (
                    <Link
                      to={pluginProviderPanelHref(pluginInfo)}
                      data-attention-fix={provider.id}
                      className={`inline-flex min-h-7 shrink-0 items-center px-1 pointer-coarse:min-h-10 ${TEXT_BUTTON}`}
                    >
                      {pluginInfo.readiness === 'auth_required'
                        ? t('st.connections.plugin.signIn')
                        : t('st.connections.plugin.manage')}
                    </Link>
                  ) : needsKey ? (
                    <button
                      type="button"
                      data-attention-fix={provider.id}
                      className={`min-h-7 shrink-0 px-1 pointer-coarse:min-h-10 ${TEXT_BUTTON}`}
                      onClick={() => { openProviderKeyField(provider.id); }}
                    >
                      {t('st.ai.fix.key')}
                    </button>
                  ) : method !== undefined && (accountFacts?.state === 'signIn' || accountFacts?.state === 'reconnect') ? (
                    <button
                      type="button"
                      data-attention-fix={provider.id}
                      disabled={oauthFlow.busy !== null}
                      className={`min-h-7 shrink-0 px-1 pointer-coarse:min-h-10 ${TEXT_BUTTON}`}
                      onClick={() => {
                        openProviderRow(provider.id);
                        void oauthFlow.start(method);
                      }}
                    >
                      {accountFacts.state === 'signIn' ? t('st.account.signIn') : t('st.account.signInAgain')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-attention-fix={provider.id}
                      className={`min-h-7 shrink-0 px-1 pointer-coarse:min-h-10 ${TEXT_BUTTON}`}
                      onClick={() => { openProviderRow(provider.id); }}
                    >
                      {t('st.profiles.openThere')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div data-model-specs-status className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-faint">
        <span role="status">
          {t('st.connections.specsSource')}{' · '}
          {specs.lastSuccess === null
            ? t('st.connections.specsBuiltin')
            : t('st.connections.specsLastSuccess', { time: time.absoluteTime(new Date(specs.lastSuccess).toISOString()) ?? '' })}
          {specs.refreshing ? ` · ${t('st.connections.specsRefreshing')}` : specs.failed ? ` · ${t('st.connections.specsFailed')}` : ''}
        </span>
        <button type="button" className={SECONDARY_BUTTON} disabled={specs.refreshing} onClick={specs.refresh}>{t('st.connections.specsRefresh')}</button>
      </div>
      {empty ? (
        <div id="st-card-providers" data-providers-zone="connections">
          <ModelConnectCard surface="settings" configuredProviderIds={chatProviderIds}
            onConnected={() => { void refreshProviderData(); }} onOpenCustomForm={() => setCustomFormOpen(true)} onPrepareCatalog={prepareCatalog} />
        </div>
      ) : (
        <div data-providers-zone="connections">
          <SectionCard id="st-card-providers" title={t('st.ai.tab.connections')} actions={addButton}>
            <div className="space-y-3">
              {providerItems.length > 0 ? (
                <ListToolbar
                  view={view}
                  total={providerItems.length}
                  filters={filters}
                  sorts={sorts}
                  searchLabel={t('st.connections.search')}
                  searchPlaceholder={t('st.connections.searchPlaceholder')}
                />
              ) : null}
              {providerItems.length > 0 && view.visible.length === 0 ? (
                <ListEmpty
                  kind="no-match"
                  title={t('st.connections.noMatchTitle')}
                  body={view.query.trim() !== '' ? t('st.connections.noMatches', { query: view.query.trim() }) : undefined}
                  onClear={view.clear}
                />
              ) : null}
              {view.visible.length > 0 ? (
                <div data-connection-list>
                  <ListBody
                    items={view.visible}
                    keyOf={keyOf}
                    density={view.density}
                    label={t('st.ai.tab.connections')}
                    renderRow={renderProvider}
                  />
                </div>
              ) : null}
              {providersQuery.isLoading ? (
                <SettingsLoading label={t('st.ai.status.loading')} rows={2} />
              ) : null}
              {[providersQuery, modelsQuery].filter((query) => query.isError).map((query, index) => (
                <div key={index} data-providers-read-error>
                  <SettingsLoadFailure
                    message={t('st.ai.listFailed', { detail: errorText(locale, query.error) })}
                    retrying={query.isFetching}
                    onRetry={() => { void query.refetch(); }}
                  />
                </div>
              ))}
            </div>
          </SectionCard>
        </div>
      )}

      <details
        className="group"
        data-providers-zone="harnesses"
        data-engines-fold
        open={enginesOpen}
        onToggle={(event) => { setEnginesOpen(event.currentTarget.open); }}
      >
        <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md px-1 text-[13px] leading-5 font-normal text-ink-soft hover:bg-ink/[0.04] hover:text-ink focus-visible:outline-2 focus-visible:outline-selected-ink pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
          <DisclosureChevron open={false} className="text-ink-soft transition-transform group-open:rotate-90" />
          {t('st.ai.engines.fold')}
        </summary>
        {enginesOpen ? (
          <div className="pt-3">
            <SectionCard id="st-card-engines" title={t('st.providers.localConnectionsTitle')} actions={<ExternalEnginesVisibilitySwitch />}>
              <ExternalEnginesList />
              <div className="mt-4">
                <Link
                  to="/settings/external-clients"
                  data-external-clients-entry
                  title={t('st.engines.externalClientsEntryHint')}
                  className="-ml-1.5 inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 text-[13px] leading-5 text-ink-soft transition-colors hover:bg-ink/[0.04] hover:text-ink focus-visible:outline-2 focus-visible:outline-selected-ink"
                >
                  <Icon name="external" size={12} className="shrink-0 text-ink-faint" />
                  <span className="min-w-0 truncate">{t('st.engines.externalClientsEntry')}</span>
                  <Icon name="chevron" size={12} className="shrink-0 text-ink-faint" />
                </Link>
              </div>
            </SectionCard>
          </div>
        ) : null}
      </details>

      <ModelMaintenance />
    </div>
  );

  const editingModels = editing === undefined ? EMPTY_MODELS : (modelsByProvider.get(editing.id) ?? EMPTY_MODELS);
  const pageWithDetail = requestedAdvancedModel === null ? page : (
    <ModelDetailSplit list={page} models={modelsQuery.data?.items ?? []} providers={allProviders}
      ready={modelsQuery.isSuccess} onChanged={refreshProviderData} queryParam={ADVANCED_MODEL_QUERY_PARAM}
      providerLabel={(id) => { const item = allProviders.find((entry) => entry.id === id); return item === undefined ? id : nameOf(item); }} />
  );
  return (
    <>
      {pageWithDetail}
      {editing !== undefined ? (
        <ProviderDialog key={`${editing.id}:${editorTarget?.initialModelId ?? ''}`} title={t('st.connections.manageName', { name: nameOf(editing) })}
          mode="edit" onClose={closeEditor}>
          {!modelsQuery.isSuccess ? <Hint>{t('st.ai.status.loading')}</Hint> : (
            <ProviderEditor provider={editing} models={editingModels} initialModelId={editorTarget?.initialModelId}
              focusKey={editorForLocation?.focusKey} managed={accountProviders.has(editing.id)} accountMethod={methodFor(editing.id)}
              onSaved={refreshProviderData} onCommitted={closeEditor}
              onAdvancedModel={(id) => {
                void navigateGuarded(changeModelParam(ADVANCED_MODEL_QUERY_PARAM, id), undefined, () => {});
              }} />
          )}
        </ProviderDialog>
      ) : addOpen ? (
        <ProviderDialog title={t('st.connections.addTitle')} mode="add" onClose={closeAdd}>
          <div id={hash === '#st-card-auth' ? 'st-card-auth' : 'st-card-providers-add'}>{addContent}</div>
        </ProviderDialog>
      ) : null}
    </>
  );
}

export { ProvidersSection as ConnectionsTab };
