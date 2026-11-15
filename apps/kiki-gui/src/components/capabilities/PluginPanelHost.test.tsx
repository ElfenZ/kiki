// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { MediaPreviewContext, type MediaPreviewApi } from '../mediaPreviewContext';
import { PluginPanelHost } from './PluginPanelHost';
import { bridgeBody } from './pluginPanelBridge';

const client = vi.hoisted(() => ({
  getPluginPanelDocument: vi.fn(async () => ({ html: '<p>Tree</p>', sandbox: 'allow-scripts' })),
  callPluginPanelBridge: vi.fn(async () => ({ result: { path: '/workspace/note.md' } })),
}));
vi.mock('../../state/connection', () => ({ useOptionalConnection: () => ({ client }), useConnection: () => ({ client }) }));
vi.mock('../../host', () => ({ useHost: () => ({}) }));

it('pins scope, preserves the sandbox and opens only a validated native file response', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const openFile = vi.fn();
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => {
      root.render(<QueryClientProvider client={query}><I18nProvider><MediaPreviewContext.Provider value={{ openFile } as unknown as MediaPreviewApi}><PluginPanelHost pluginId="tree" panelId="files" workspaceId="pinned" /></MediaPreviewContext.Provider></I18nProvider></QueryClientProvider>);
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const frame = container.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    const send = (origin: string, source: MessageEventSource | null = frame.contentWindow) => window.dispatchEvent(new MessageEvent('message', {
      origin, source, data: { channel: 'kiki.panel.v1', kind: 'request', id: 1, method: 'plugin.openFile', path: 'note.md', workspace_id: 'forged', session_id: 'forged' },
    }));
    client.callPluginPanelBridge.mockClear();
    await act(async () => { send('https://example.test'); send('null', window); });
    expect(client.callPluginPanelBridge).not.toHaveBeenCalled();
    await act(async () => { send('null'); });
    expect(client.callPluginPanelBridge).toHaveBeenCalledWith('tree', 'files', { method: 'plugin.openFile', path: 'note.md', workspace_id: 'pinned', session_id: undefined });
    expect(openFile).toHaveBeenCalledWith('/workspace/note.md');
    openFile.mockClear();
    client.callPluginPanelBridge.mockRejectedValueOnce(new Error('outside workspace'));
    await act(async () => { send('null'); });
    expect(openFile).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    query.clear();
    container.remove();
  }
});

it('requires a bounded path and a host-owned scope', () => {
  const request = { channel: 'kiki.panel.v1', kind: 'request', id: 1, method: 'plugin.openFile' } as const;
  expect(bridgeBody({ ...request, path: 'note.md' })).toBe('no workspace');
  for (const path of ['', 'a'.repeat(4097), '\0', 42]) expect(bridgeBody({ ...request, path }, 'session')).toBe('invalid file path');
  expect(bridgeBody({ ...request, path: 'note.md' }, 'session')).toEqual({ method: 'plugin.openFile', path: 'note.md', session_id: 'session', workspace_id: undefined });
});
