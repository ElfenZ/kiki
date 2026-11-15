/**
 * PluginComposerSlots — E12 Slot 1 (`composer-toolbar`) plus the shared
 * authenticated broker query & declarative slot action executor consumed by all
 * E12 GUI extension mounts.
 *
 * Uses the active Kiki connection's endpoint and bearer/cookie credentials to
 * read `GET /api/plugins/gui-slots` (keyed under `['plugins', 'gui-slots', ...]`
 * so `event.plugin.changed` invalidates it automatically) and to dispatch
 * `invoke_plugin_route` calls against `/api/plugins/:pluginId/routes/*`.
 */

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query';
import { UNSAFE_LocationContext, UNSAFE_NavigationContext } from 'react-router-dom';

import {
  listPluginGuiSlotsResponseSchema,
  type PluginGuiSlotContribution,
  type PluginSlotAction,
} from '@kiki/protocol';
import {
  requestPluginPromptInsert,
  resolvePluginLocalizedText,
  selectComposerToolbarSlots,
  type PluginComposerToolbarSlotContribution,
} from '@kiki/session-core';
import { errorText } from '@kiki/session-core/i18n';
import { appendToDraft } from '@kiki/session-core/composer';
import { readLastSessionId } from '@kiki/session-core/settings';

import { useI18n } from '../../i18n';
import { API_CODES, ApiError } from '../../lib/client';
import {
  queueSessionPluginPanelOpen,
  requestSessionPluginPanelOpen,
} from '../../lib/pluginPanelPreview';
import { pushToast } from '../../lib/toasts';
import * as connectionState from '../../state/connection';
import type { ConnectionValue } from '../../state/connection';
import { Icon, resolvePluginSlotIconName, Spinner } from '../icons';
import { useMediaPreview } from '../mediaPreviewContext';
import { useMediaQuery } from '../../lib/layoutHooks';
import { COMPOSER_ICON_BUTTON_CLASS, COMPOSER_PANEL_START, MENU_ROW_CLASS, useComposerPanelAnchor, usePopover } from '../ComposerControls';
import { POPOVER_SURFACE_CLASS } from '../SearchableSelect';

const EMPTY_GUI_SLOTS: readonly PluginGuiSlotContribution[] = [];
const FALLBACK_QUERY_CLIENT = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function useSafeOptionalConnection(): ConnectionValue | null {
  try {
    if ('useOptionalConnection' in connectionState && typeof connectionState.useOptionalConnection === 'function') {
      return connectionState.useOptionalConnection() ?? null;
    }
  } catch {
    // Partial test mocks of `state/connection` may omit `useOptionalConnection` so accessing the proxy getter throws.
  }
  try {
    if ('useConnection' in connectionState && typeof connectionState.useConnection === 'function') {
      return connectionState.useConnection() ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function hasBrokerConnection(connection: ConnectionValue | null | undefined): connection is ConnectionValue {
  return connection !== null && connection !== undefined && typeof connection.config?.url === 'string';
}

export interface PluginGuiSlotScope {
  readonly workspaceId?: string;
  readonly sessionId?: string;
  readonly enabled?: boolean;
}

function buildBrokerApiUrl(connection: ConnectionValue, path: string, query?: Record<string, string | undefined>): URL {
  const rawBase = connection.config.url.trim().replace(/\/+$/u, '');
  const baseOrigin = rawBase === ''
    ? (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://127.0.0.1')
    : rawBase;
  const url = new URL(`/api${path.startsWith('/') ? path : `/${path}`}`, `${baseOrigin}/`);
  if (query !== undefined) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(key, value);
      }
    }
  }
  return url;
}

function buildBrokerHeaders(connection: ConnectionValue, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/json',
  };
  const token = connection.config.token.trim();
  if (token !== '') {
    headers['authorization'] = `Bearer ${token}`;
  }
  if (hasBody) {
    headers['content-type'] = 'application/json';
  }
  return headers;
}

export async function fetchPluginGuiSlots(
  connection: ConnectionValue,
  scope: PluginGuiSlotScope,
  signal?: AbortSignal,
): Promise<readonly PluginGuiSlotContribution[]> {
  const url = buildBrokerApiUrl(connection, '/plugins/gui-slots', {
    session_id: scope.sessionId,
    workspace_id: scope.sessionId === undefined ? scope.workspaceId : undefined,
  });
  const response = await fetch(url, {
    method: 'GET',
    headers: buildBrokerHeaders(connection, false),
    credentials: connection.config.token.trim() === '' ? 'include' : 'same-origin',
    signal,
  });
  if (response.status === 404) return EMPTY_GUI_SLOTS;
  if (!response.ok) {
    throw new ApiError({
      code: API_CODES.INVALID_RESPONSE,
      msg: `HTTP ${response.status} — plugin GUI slots request failed`,
      data: null,
    });
  }
  let envelope: unknown = null;
  try {
    envelope = await response.json();
  } catch {
    throw new ApiError({
      code: API_CODES.INVALID_RESPONSE,
      msg: `HTTP ${response.status} — invalid plugin GUI slots response`,
      data: null,
    });
  }
  if (
    envelope === null ||
    typeof envelope !== 'object' ||
    !('code' in envelope) ||
    typeof (envelope as { code: unknown }).code !== 'number'
  ) {
    throw new ApiError({
      code: API_CODES.INVALID_RESPONSE,
      msg: `HTTP ${response.status} — malformed plugin GUI slots envelope`,
      data: null,
    });
  }
  const typedEnvelope = envelope as { code: number; msg?: string; data?: unknown };
  if (typedEnvelope.code !== 0) {
    throw new ApiError({
      code: typedEnvelope.code,
      msg: typeof typedEnvelope.msg === 'string' ? typedEnvelope.msg : `Plugin GUI slots failed (${typedEnvelope.code})`,
      data: typedEnvelope.data ?? null,
    });
  }
  if (!('data' in typedEnvelope)) {
    throw new ApiError({
      code: API_CODES.INVALID_RESPONSE,
      msg: `HTTP ${response.status} — missing plugin GUI slots payload`,
      data: null,
    });
  }
  const rawData = typedEnvelope.data;
  const rawSlots =
    rawData !== null &&
    typeof rawData === 'object' &&
    'slots' in rawData &&
    Array.isArray((rawData as { slots: unknown }).slots)
      ? ((rawData as { slots: readonly unknown[] }).slots)
      : null;
  const normalizedData =
    rawSlots === null
      ? rawData
      : {
          ...(rawData as Record<string, unknown>),
          slots: rawSlots.map((entry) => {
            if (entry === null || typeof entry !== 'object' || !('icon' in entry)) return entry;
            const { icon: _icon, ...rest } = entry as Record<string, unknown>;
            return rest;
          }),
        };
  const parsed = listPluginGuiSlotsResponseSchema.safeParse(normalizedData);
  if (!parsed.success) {
    throw new ApiError({
      code: API_CODES.INVALID_RESPONSE,
      msg: 'Invalid plugin GUI slots schema',
      data: null,
    });
  }
  if (rawSlots === null) return parsed.data.slots;
  return parsed.data.slots.map((slot, index) => {
    const rawEntry = rawSlots[index];
    const rawIcon =
      rawEntry !== null &&
      typeof rawEntry === 'object' &&
      'icon' in rawEntry &&
      typeof (rawEntry as { icon?: unknown }).icon === 'string'
        ? (rawEntry as { icon: string }).icon
        : undefined;
    return rawIcon === undefined ? slot : ({ ...slot, icon: rawIcon } as PluginGuiSlotContribution);
  });
}

export async function invokePluginBrokerRoute(
  connection: ConnectionValue,
  input: {
    readonly pluginId: string;
    readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly subpath: string;
    readonly body?: Record<string, unknown>;
    readonly sessionId?: string;
    readonly workspaceId?: string;
    readonly spaceId?: string;
    readonly signal?: AbortSignal;
  },
): Promise<unknown> {
  const cleanSubpath = input.subpath.replace(/^\/+/, '');
  const url = buildBrokerApiUrl(
    connection,
    `/plugins/${encodeURIComponent(input.pluginId)}/routes/${cleanSubpath}`,
    {
      session_id: input.sessionId,
      workspace_id: input.workspaceId,
      space_id: input.spaceId,
    },
  );
  const hasBody = (input.method === 'POST' || input.method === 'PUT') && input.body !== undefined;
  const response = await fetch(url, {
    method: input.method,
    headers: buildBrokerHeaders(connection, hasBody),
    credentials: connection.config.token.trim() === '' ? 'include' : 'same-origin',
    body: hasBody ? JSON.stringify(input.body) : undefined,
    signal: input.signal,
  });
  let envelope: unknown = null;
  try {
    envelope = await response.json();
  } catch {
    throw new ApiError({
      code: API_CODES.INVALID_RESPONSE,
      msg: `HTTP ${response.status} — invalid response`,
      data: null,
    });
  }
  if (
    envelope === null ||
    typeof envelope !== 'object' ||
    !('code' in envelope) ||
    typeof (envelope as { code: unknown }).code !== 'number'
  ) {
    throw new ApiError({
      code: API_CODES.INVALID_RESPONSE,
      msg: `HTTP ${response.status} — malformed envelope`,
      data: null,
    });
  }
  const typed = envelope as { code: number; msg?: string; data?: unknown };
  if (typed.code !== 0) {
    throw new ApiError({
      code: typed.code,
      msg: typeof typed.msg === 'string' ? typed.msg : `Plugin route failed (${typed.code})`,
      data: typed.data ?? null,
    });
  }
  return typed.data ?? null;
}

export function pluginGuiSlotsQueryKey(scopeId: string, scope: PluginGuiSlotScope) {
  return [
    'plugins',
    'gui-slots',
    scopeId,
    scope.sessionId ?? '',
    scope.sessionId === undefined ? (scope.workspaceId ?? '') : '',
  ] as const;
}

export function usePluginGuiSlots(scope: PluginGuiSlotScope = {}): {
  readonly slots: readonly PluginGuiSlotContribution[];
  readonly isLoading: boolean;
} {
  const connection = useSafeOptionalConnection();
  const contextQueryClient = useContext(QueryClientContext);
  const canQueryBroker = hasBrokerConnection(connection) && contextQueryClient !== undefined && scope.enabled !== false;
  const scopeId = connection?.scopeId ?? 'disconnected';
  const query = useQuery(
    {
      queryKey: pluginGuiSlotsQueryKey(scopeId, scope),
      queryFn: ({ signal }) => fetchPluginGuiSlots(connection!, scope, signal),
      enabled: canQueryBroker,
      staleTime: 15_000,
      retry: false,
    },
    contextQueryClient ?? FALLBACK_QUERY_CLIENT,
  );
  return {
    slots: query.data ?? EMPTY_GUI_SLOTS,
    isLoading: query.isPending && canQueryBroker,
  };
}

export function buildPluginPanelHref(input: {
  readonly pluginId: string;
  readonly panelId: string;
  readonly sessionId?: string;
  readonly workspaceId?: string;
}): string {
  const params = new URLSearchParams();
  params.set('panel', `${input.pluginId}:${input.panelId}`);
  const effectiveSessionId = input.sessionId ?? (input.workspaceId === undefined ? readLastSessionId() : undefined);
  if (effectiveSessionId !== undefined && effectiveSessionId !== '') {
    params.set('session', effectiveSessionId);
  } else if (input.workspaceId !== undefined && input.workspaceId !== '') {
    params.set('workspace', input.workspaceId);
  }
  return `/capabilities?${params.toString()}`;
}

export interface ExecutePluginActionOptions {
  readonly pluginId: string;
  readonly label: string;
  readonly action: PluginSlotAction;
  readonly sessionId?: string;
  readonly workspaceId?: string;
  readonly args?: string;
  readonly contextPayload?: Record<string, unknown>;
  readonly onOpenPanel?: (pluginId: string, panelId: string) => void;
}

export function useExecutePluginSlotAction() {
  const connection = useSafeOptionalConnection();
  const queryClient = useContext(QueryClientContext);
  const mediaPreview = useMediaPreview();
  const navigationContext = useContext(UNSAFE_NavigationContext);
  const locationContext = useContext(UNSAFE_LocationContext);
  const currentPathname = locationContext?.location.pathname;
  const navigateTo = useCallback(
    async (to: string) => {
      if (navigationContext !== null && navigationContext.navigator !== undefined) {
        navigationContext.navigator.push(to);
      }
    },
    [navigationContext],
  );
  const { t, locale } = useI18n();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const execute = useCallback(
    async (options: ExecutePluginActionOptions, actionKey?: string): Promise<boolean> => {
      const { action, pluginId, label, sessionId, workspaceId, args, contextPayload, onOpenPanel } = options;
      if (action.kind === 'insert_prompt') {
        const handled = requestPluginPromptInsert(sessionId, {
          text: action.text,
          submit: action.submit,
          args,
        });
        if (!handled && sessionId !== undefined) {
          appendToDraft(sessionId, args !== undefined && args.trim() !== '' ? `${action.text}\n${args.trim()}` : action.text);
        } else if (!handled && sessionId === undefined) {
          await navigateTo('/new');
          requestAnimationFrame(() => {
            requestPluginPromptInsert(undefined, { text: action.text, submit: action.submit, args });
          });
        }
        return true;
      }

      if (action.kind === 'open_plugin_panel') {
        if (onOpenPanel !== undefined) {
          onOpenPanel(pluginId, action.panelId);
          return true;
        }
        if (mediaPreview?.openPluginPanel !== undefined) {
          if (mediaPreview.previewPanelOpen && mediaPreview.activePluginPanelKey === `${pluginId}:${action.panelId}`) {
            mediaPreview.togglePreviewPanel();
          } else {
            mediaPreview.openPluginPanel(pluginId, action.panelId, label, workspaceId);
          }
          return true;
        }
        if (
          requestSessionPluginPanelOpen(
            { pluginId, panelId: action.panelId, title: label },
            sessionId,
          )
        ) {
          return true;
        }
        const targetSessionId = sessionId;
        if (targetSessionId !== undefined && targetSessionId !== '') {
          const targetRoute = `/s/${encodeURIComponent(targetSessionId)}`;
          const alreadyAtTargetSession =
            currentPathname === targetRoute ||
            (currentPathname !== undefined && currentPathname.startsWith(`${targetRoute}/`));
          if (!alreadyAtTargetSession) {
            queueSessionPluginPanelOpen(
              { pluginId, panelId: action.panelId, title: label },
              targetSessionId,
            );
            await navigateTo(targetRoute);
            return true;
          }
        }
        await navigateTo(
          buildPluginPanelHref({
            pluginId,
            panelId: action.panelId,
            sessionId,
            workspaceId,
          }),
        );
        return true;
      }

      if (action.kind === 'open_settings_section') {
        const cleanSection = action.sectionId.replace(/^\/+/, '');
        if (cleanSection === 'plugins' || cleanSection === 'extensions') {
          await navigateTo(`/settings/${cleanSection}?plugin=${encodeURIComponent(pluginId)}`);
        } else {
          await navigateTo(`/settings/${encodeURIComponent(cleanSection)}`);
        }
        return true;
      }

      if (!hasBrokerConnection(connection)) return false;
      const currentKey = actionKey ?? `${pluginId}:${action.method}:${action.subpath}`;
      setBusyKey(currentKey);
      try {
        const mergedBody =
          action.body === undefined && contextPayload === undefined && (args === undefined || args === '')
            ? undefined
            : {
                ...action.body,
                ...(args !== undefined && args !== '' ? { args } : undefined),
                ...contextPayload,
              };
        await invokePluginBrokerRoute(connection, {
          pluginId,
          method: action.method,
          subpath: action.subpath,
          body: mergedBody,
          sessionId,
          workspaceId,
          spaceId: connection.meta?.current_space_id ?? undefined,
        });
        await queryClient?.invalidateQueries({ queryKey: ['plugins', 'gui-slots'] });
        return true;
      } catch (error) {
        pushToast({
          tone: 'error',
          text: t('pluginSlot.actionFailed', {
            label,
            detail: errorText(locale, error),
          }),
        });
        return false;
      } finally {
        setBusyKey((prev) => (prev === currentKey ? null : prev));
      }
    },
    [connection, currentPathname, locale, mediaPreview, navigateTo, queryClient, t],
  );

  return { execute, busyKey };
}

const TONE_CLASSES: Readonly<Record<PluginComposerToolbarSlotContribution['tone'], string>> = {
  neutral: '',
  accent: 'text-accent-ink',
  warning: 'text-amber-ink',
};

export function PluginComposerSlots({
  slots,
  sessionId,
  workspaceId,
  disabled = false,
  onOpenPanel,
}: {
  readonly slots?: readonly PluginGuiSlotContribution[];
  readonly sessionId?: string;
  readonly workspaceId?: string;
  readonly disabled?: boolean;
  readonly onOpenPanel?: (pluginId: string, panelId: string) => void;
}) {
  const { t, locale } = useI18n();
  const queried = usePluginGuiSlots({ sessionId, workspaceId });
  const effectiveSlots = slots ?? queried.slots;
  const toolbarSlots = selectComposerToolbarSlots(effectiveSlots);
  const { execute, busyKey } = useExecutePluginSlotAction();

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const narrowViewport = useMediaQuery('(max-width: 639px)');
  const [compactToolbar, setCompactToolbar] = useState(false);
  const hasSlots = toolbarSlots.length > 0;
  useLayoutEffect(() => {
    const toolbar = rootRef.current?.closest('[data-composer-toolbar]');
    if (toolbar === null || toolbar === undefined || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setCompactToolbar(entry.contentRect.width < 480);
    });
    observer.observe(toolbar);
    return () => { observer.disconnect(); };
  }, [hasSlots]);
  const compact = narrowViewport || compactToolbar;
  // At most two controls on roomy toolbars; one on compact toolbars. A lone
  // contribution stays direct, while multiple compact entries share a menu.
  const directCount = compact && toolbarSlots.length > 1 ? 0 : toolbarSlots.length > 2 ? 1 : toolbarSlots.length;
  const directSlots = toolbarSlots.slice(0, directCount);
  const overflowSlots = toolbarSlots.slice(directCount);
  const menuOpen = open && overflowSlots.length > 0 && !disabled;
  const close = (refocus?: boolean) => {
    setOpen(false);
    if (refocus === true) triggerRef.current?.focus();
  };
  const onKeyDown = usePopover(menuOpen, close, rootRef, 'composer-plugin-shortcuts');
  useComposerPanelAnchor(rootRef, menuOpen);
  useEffect(() => {
    if (overflowSlots.length === 0 || disabled) setOpen(false);
  }, [overflowSlots.length, disabled]);
  useEffect(() => {
    if (!menuOpen) return;
    rootRef.current?.querySelector<HTMLButtonElement>('[data-menu-row]:not(:disabled)')?.focus();
  }, [menuOpen]);

  if (!hasSlots) return null;

  const renderSlot = (slot: PluginComposerToolbarSlotContribution, inMenu: boolean) => {
    const key = `${slot.pluginId}:${slot.id}`;
    const label = resolvePluginLocalizedText(slot.label, locale);
    const tooltip = slot.tooltip === undefined ? label : resolvePluginLocalizedText(slot.tooltip, locale);
    const isBusy = busyKey === key;
    const icon = resolvePluginSlotIconName({
      icon: slot.icon,
      pluginId: slot.pluginId,
      panelId: slot.action.kind === 'open_plugin_panel' ? slot.action.panelId : undefined,
      fallback: 'plugin',
    });
    const badge = slot.badgeText;
    return <button
      key={key}
      type="button"
      role={inMenu ? 'menuitem' : undefined}
      data-menu-row={inMenu ? '' : undefined}
      disabled={disabled || isBusy}
      aria-busy={isBusy || undefined}
      title={badge ? `${tooltip} · ${badge}` : tooltip}
      aria-label={badge ? `${label} · ${badge}` : label}
      data-plugin-composer-slot={key}
      data-plugin-slot-tone={slot.tone}
      onClick={() => {
        // Keep pending broker actions visible, then close only after success.
        void execute({ pluginId: slot.pluginId, label, action: slot.action, sessionId, workspaceId, onOpenPanel }, key)
          .then((handled) => { if (handled && inMenu) close(true); });
      }}
      className={`${inMenu ? MENU_ROW_CLASS : `${COMPOSER_ICON_BUTTON_CLASS} relative`} ${TONE_CLASSES[slot.tone]}`}
    >
      {isBusy ? <Spinner label={label} /> : <Icon name={icon} size={14} className="shrink-0" />}
      {inMenu ? <span className="min-w-0 flex-1 truncate">{label}</span> : null}
      {badge ? <span data-plugin-slot-badge className={inMenu ? 'shrink-0 font-mono text-[11px] text-ink-faint tabular-nums' : 'sr-only'}>{badge}</span> : null}
      {badge && !inMenu ? <span aria-hidden className="absolute top-1 right-1 h-1 w-1 rounded-full bg-current" /> : null}
    </button>;
  };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={t('pluginSlot.toolbarAria')}
      data-plugin-composer-slots
      onKeyDown={onKeyDown}
      className="relative flex shrink-0 items-center gap-0.5"
    >
      {directSlots.map((slot) => renderSlot(slot, false))}
      {overflowSlots.length > 0 ? <button
        ref={triggerRef}
        type="button"
        data-plugin-composer-more
        disabled={disabled}
        aria-label={t('pluginSlot.toolbarAria')}
        title={t('pluginSlot.toolbarAria')}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={COMPOSER_ICON_BUTTON_CLASS}
        onClick={() => { setOpen((value) => !value); }}
      ><Icon name="more" size={14} /></button> : null}
      {menuOpen ? <div
        role="menu"
        aria-label={t('pluginSlot.toolbarAria')}
        data-plugin-composer-menu
        className={`anim-enter ${COMPOSER_PANEL_START} max-h-[var(--cp-max-h,240px)] w-60 overflow-y-auto p-1 ${POPOVER_SURFACE_CLASS}`}
      >{overflowSlots.map((slot) => renderSlot(slot, true))}</div> : null}
    </div>
  );
}
