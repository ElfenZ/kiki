import { inspectOfficeArchive, OfficeArchiveError } from './archive';
import './sandbox.css';

export type OfficeFormat = 'docx' | 'pptx' | 'xlsx';
export type OfficeLocale = 'zh' | 'en';
export type OfficeFailure = 'invalid' | 'encrypted' | 'limits' | 'render';
export type OfficeWarning = 'blocked' | 'content' | 'page';
export type ViewerEvent =
  | { type: 'ready' }
  | { type: 'page'; page: number; count: number }
  | { type: 'warning'; code: OfficeWarning; page?: number }
  | { type: 'error'; code: OfficeFailure };
export type ViewerCommand = { type: 'zoom'; percent: number } | { type: 'page'; page: number };
export interface OfficeRenderer {
  zoom(percent: number): void;
  goTo?(page: number): void;
}
export interface RendererInput {
  root: HTMLElement;
  bytes: ArrayBuffer;
  locale: OfficeLocale;
  zoomPercent: number;
  send: (event: ViewerEvent) => void;
}

export function serveOfficeSandbox(format: OfficeFormat, render: (input: RendererInput) => Promise<OfficeRenderer>): void {
  const root = document.querySelector<HTMLElement>('#office-root')!;
  // The libraries render links, but the preview deliberately has no navigation surface.
  const removeLinkAction = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('a, area, [role="link"]') !== null) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  document.addEventListener('click', removeLinkAction, true);
  document.addEventListener('auxclick', removeLinkAction, true);
  document.addEventListener('dragstart', removeLinkAction, true);
  const init = (event: MessageEvent<unknown>) => {
    if (event.source !== window.parent || !event.isTrusted || event.ports.length !== 1) return;
    const data = event.data as { bytes?: unknown; locale?: unknown; zoomPercent?: unknown } | null;
    if (!(data?.bytes instanceof ArrayBuffer) || (data.locale !== 'zh' && data.locale !== 'en')) return;
    window.removeEventListener('message', init);
    const port = event.ports[0]!;
    const send = (message: ViewerEvent) => port.postMessage(message);
    const { bytes, locale } = data;
    document.documentElement.lang = locale;
    let zoomPercent = typeof data.zoomPercent === 'number' ? data.zoomPercent : 100;
    let renderer: OfficeRenderer | undefined;
    port.onmessage = (message: MessageEvent<ViewerCommand>) => {
      const command = message.data;
      if (command?.type === 'zoom' && Number.isFinite(command.percent)) {
        zoomPercent = Math.max(50, Math.min(300, command.percent));
        renderer?.zoom(zoomPercent);
      } else if (command?.type === 'page' && Number.isSafeInteger(command.page) && command.page > 0) {
        renderer?.goTo?.(command.page);
      }
    };
    document.addEventListener('securitypolicyviolation', () => { send({ type: 'warning', code: 'blocked' }); }, { once: true });
    root.addEventListener('error', (e: Event) => {
      if (e.target instanceof HTMLImageElement && e.target.hasAttribute('src')) send({ type: 'warning', code: 'content' });
    }, true);
    void (async () => {
      try {
        if (format !== 'xlsx') {
          const info = await inspectOfficeArchive(bytes, format);
          if (info.omittedContent) send({ type: 'warning', code: 'content' });
        }
        renderer = await render({ root, bytes, locale, zoomPercent, send });
        renderer.zoom(zoomPercent);
      } catch (error) {
        send({ type: 'error', code: error instanceof OfficeArchiveError ? error.code : 'render' });
      }
    })();
    window.addEventListener('pagehide', () => { port.close(); }, { once: true });
  };
  window.addEventListener('message', init);
}
