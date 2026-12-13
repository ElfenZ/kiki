import { useContext, useEffect, useRef, useState } from 'react';
import { type DocumentPreviewSource } from '@kiki/protocol';
import { basenameOf } from '@kiki/session-core/composer/media';
import { useHost } from '../../host';
import { browserAnchorSaveSink } from '../../host/saveSink';
import { useI18n } from '../../i18n';
import { Icon } from '../icons';
import { SECONDARY_BUTTON } from '../ui';
import { DocumentZoomControl } from './DocumentZoomControl';
import type { DocumentTabViewProps } from './DocumentTabView';
import { PreviewHeaderActionsPortal, usePreviewHeaderSlot } from './PreviewHeaderSlot';
import { ChangedOnDiskStrip } from './shared';
import { OfficeDownloadActions } from './officeSandbox/downloadActions';
import type { OfficeFailure, OfficeFormat, ViewerCommand, ViewerEvent } from './officeSandbox/bridge';
import { copyOfficeSource, OfficeReadError, officeReadError, pinnedOfficeSource, readOfficeSource } from './officeSandbox/source';

const RENDERER = {
  docx: () => import('virtual:office-sandbox/docx'),
  pptx: () => import('virtual:office-sandbox/pptx'),
  xlsx: () => import('virtual:office-sandbox/xlsx'),
};

type ReadFailure = OfficeReadError['reason'];
type OfficeState =
  | { kind: 'loading' }
  | { kind: 'unreadable'; reason: ReadFailure }
  | { kind: 'readable'; source: DocumentPreviewSource; url?: string; bytes?: ArrayBuffer; error?: OfficeFailure };
const LOADING: OfficeState = { kind: 'loading' };

export function OfficeTabView({ format, source, sessionId, client, active = true, headerSubtitle, headerActions,
  onReadStateChange, fileWriteEpoch, externalReloadNonce, officeTabKey }: DocumentTabViewProps & { format: OfficeFormat }) {
  const { t, locale } = useI18n();
  const host = useHost();
  const slot = usePreviewHeaderSlot();
  const name = source.kind === 'workspace' ? basenameOf(source.path) : source.name ?? basenameOf(source.fileId);
  const unconfirmedRuntime = source.kind === 'workspace' && source.runtimeId === undefined;
  const wire: DocumentPreviewSource = source.kind === 'workspace'
    ? { kind: 'workspace', path: source.path, runtime_id: source.runtimeId }
    : { kind: 'session-media', file_id: source.fileId, name: source.name, media_type: source.mediaType };
  const key = JSON.stringify(wire);
  const [reload, setReload] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [epoch, setEpoch] = useState(fileWriteEpoch);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const [result, setResult] = useState<{ identity: string; client: typeof client; connection?: AbortSignal; state: OfficeState }>();
  const [frameState, setFrameState] = useState<{ frame?: HTMLIFrameElement; ready: boolean; error?: OfficeFailure; page: number; count: number; warnings: string[] }>({ ready: false, page: 1, count: 0, warnings: [] });
  const frameRef = useRef<HTMLIFrameElement>(null);
  const portRef = useRef<MessagePort | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activeRead = useRef<AbortController | null>(null);
  const downloadActions = useContext(OfficeDownloadActions);
  const lastPage = useRef(1);
  const original = useRef<{ source: DocumentPreviewSource; client: typeof client; connection: AbortSignal } | undefined>(undefined);
  const save = useRef<AbortController | undefined>(undefined);
  const callbackRef = useRef(onReadStateChange);
  callbackRef.current = onReadStateChange;
  const connection = client?.officeSourceConnectionSignal;
  const identity = `${sessionId ?? ''}\0${key}\0${format}\0${reload}\0${externalReloadNonce ?? 0}`;
  const current = active && result?.identity === identity && result.client === client && result.connection === connection
    ? result.state : LOADING;
  const frame = frameState.frame === frameRef.current ? frameState : undefined;
  const readable = current.kind === 'readable' ? current : undefined;
  const error = readable?.error ?? frame?.error;
  const ready = frame?.ready === true && readable?.url !== undefined;
  const remount = () => { setEpoch(fileWriteEpoch); setReload((value) => value + 1); };

  useEffect(() => () => { save.current?.abort(); }, [client, connection]);

  useEffect(() => {
    if (!active) { setResult(undefined); return; }
    const abort = new AbortController();
    activeRead.current = abort;
    const publish = (state: OfficeState) => {
      if (!abort.signal.aborted) setResult({ identity, client, connection, state });
    };
    const disconnect = () => {
      publish({ kind: 'unreadable', reason: 'remote-unreadable' });
      abort.abort();
    };
    connection?.addEventListener('abort', disconnect, { once: true });
    setFrameState({ ready: false, page: 1, count: 0, warnings: [] });
    setResult(undefined);
    setDownloadError(false);
    const previous = original.current;
    const input = previous !== undefined && previous.client === client && previous.connection === connection
      ? previous.source : JSON.parse(key) as DocumentPreviewSource;
    void (async () => {
      try {
        if (client === undefined || sessionId === undefined || connection?.aborted ||
          (input.kind === 'workspace' && input.runtime_id === undefined)) throw new OfficeReadError('remote-unreadable');
        const response = await client.openOfficeSource(sessionId, { source: input, intent: 'preview' }, abort.signal);
        if (response.status === 413) {
          const source = pinnedOfficeSource(input, response);
          if ((await response.json())?.code !== 41301) throw new OfficeReadError('remote-unreadable');
          if (connection !== undefined) original.current = { client, connection, source };
          publish({ kind: 'readable', source, error: 'limits' });
          return;
        }
        if (!response.ok) throw await officeReadError(response);
        if (response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') {
          await response.body?.cancel();
          throw new OfficeReadError('remote-unreadable');
        }
        let source: DocumentPreviewSource;
        try { source = pinnedOfficeSource(input, response); }
        catch (error) { await response.body?.cancel(); throw error; }
        const bytes = await readOfficeSource(response, abort.signal);
        if (connection !== undefined && !abort.signal.aborted) original.current = { client, connection, source };
        publish({ kind: 'readable', source });
        try {
          const { default: url } = await RENDERER[format]();
          publish({ kind: 'readable', source, bytes, url });
        } catch { publish({ kind: 'readable', source, error: 'render' }); }
      } catch (error) {
        publish({ kind: 'unreadable', reason: error instanceof OfficeReadError ? error.reason : 'remote-unreadable' });
      }
    })();
    return () => {
      connection?.removeEventListener('abort', disconnect);
      abort.abort();
      activeRead.current = null;
      portRef.current?.close();
      portRef.current = undefined;
      clearTimeout(timer.current);
    };
  }, [active, client, connection, format, identity, key, sessionId]);

  const readStatus = current.kind === 'unreadable' ? 'failed' : current.kind === 'readable' ? 'ready' : 'loading';
  const readReason = current.kind === 'unreadable' ? current.reason : undefined;
  useEffect(() => { if (active) callbackRef.current?.(readStatus, readReason); }, [active, readStatus, readReason]);

  const send = (command: ViewerCommand) => { portRef.current?.postMessage(command); };
  const updateZoom = (percent: number) => { setZoom(percent); send({ type: 'zoom', percent }); };
  const boot = (element: HTMLIFrameElement) => {
    const bytes = readable?.bytes;
    const target = element.contentWindow;
    if (bytes === undefined || target === null || activeRead.current?.signal.aborted !== false) return;
    if (bytes.byteLength === 0 && portRef.current !== undefined) return;
    const { port1, port2 } = new MessageChannel();
    portRef.current?.close();
    portRef.current = port1;
    const signal = activeRead.current.signal;
    const resumePage = lastPage.current;
    let initialPage = true;
    setFrameState({ frame: element, ready: false, page: 1, count: 0, warnings: [] });
    timer.current = setTimeout(() => {
      if (!signal.aborted) setFrameState((state) => ({ ...state, error: 'render' }));
    }, 90_000);
    port1.onmessage = ({ data }: MessageEvent<ViewerEvent>) => {
      if (signal.aborted || frameRef.current !== element || portRef.current !== port1) return;
      if (data?.type === 'ready' || data?.type === 'error') clearTimeout(timer.current);
      if (data?.type === 'page' && Number.isSafeInteger(data.page) && Number.isSafeInteger(data.count)
        && data.page >= 1 && data.page <= data.count && data.count <= 400) {
        if (initialPage && resumePage > 1) port1.postMessage({ type: 'page', page: Math.min(data.count, resumePage) } satisfies ViewerCommand);
        else lastPage.current = data.page;
        initialPage = false;
      }
      setFrameState((state) => {
        if (data?.type === 'ready') return { ...state, ready: true, error: undefined };
        if (data?.type === 'error' && ['invalid', 'encrypted', 'limits', 'render'].includes(data.code)) return { ...state, error: data.code };
        if (data?.type === 'page' && Number.isSafeInteger(data.page) && Number.isSafeInteger(data.count)
          && data.page >= 1 && data.page <= data.count && data.count <= 400) return { ...state, page: data.page, count: data.count };
        if (data?.type !== 'warning' || !['blocked', 'content', 'page'].includes(data.code)) return state;
        const warning = data.code === 'page' && Number.isSafeInteger(data.page) && data.page! >= 1 && data.page! <= 400
          ? `page:${data.page}` : data.code === 'blocked' ? 'blocked' : 'content';
        return state.warnings.includes(warning) || state.warnings.length >= 8 ? state : { ...state, warnings: [...state.warnings, warning] };
      });
    };
    target.postMessage({ bytes, locale, zoomPercent: zoom }, '*', [bytes, port2]);
  };

  const download = async () => {
    const confirmed = original.current;
    if (client === undefined || sessionId === undefined || confirmed === undefined || confirmed.client !== client ||
      confirmed.connection !== connection || connection.aborted || save.current !== undefined) return;
    const controller = new AbortController();
    save.current = controller;
    const signal = AbortSignal.any([connection, controller.signal]);
    setDownloading(true);
    setDownloadError(false);
    try {
      const sink = await (host.openSaveSink !== undefined ? host.openSaveSink(name) : browserAnchorSaveSink(name));
      if (sink === null) return;
      try {
        signal.throwIfAborted();
        const response = await client.openOfficeSource(sessionId, { source: confirmed.source, intent: 'download' }, signal);
        if (!response.ok) throw await officeReadError(response);
        if (response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') {
          await response.body?.cancel();
          throw new OfficeReadError('remote-unreadable');
        }
        try { pinnedOfficeSource(confirmed.source, response); }
        catch (error) { await response.body?.cancel(); throw error; }
        await copyOfficeSource(response, sink.streaming ? Infinity : 128 * 1024 * 1024, signal, (chunk) => sink.write(chunk));
        await sink.close();
      } catch (error) { await sink.abort(); throw error; }
    } catch { if (!signal.aborted) setDownloadError(true); }
    finally { save.current = undefined; setDownloading(false); }
  };

  useEffect(() => {
    if (downloadActions === undefined || officeTabKey === undefined || !active || readable === undefined) return;
    downloadActions.set(officeTabKey, () => { void download(); });
    return () => { downloadActions.delete(officeTabKey); };
  });

  if (!active) return null;
  const zh = locale === 'zh';
  const labels = {
    reload: zh ? '刷新预览' : 'Refresh preview', jump: zh ? '跳转到页码' : 'Go to page',
    download: zh ? '下载原件' : 'Download original',
    downloadError: zh ? '原件下载失败。请重试。' : 'The original could not be downloaded. Try again.',
    invalid: zh ? '文件已损坏，或内容与扩展名不符。' : 'The file is damaged or does not match its extension.',
    encrypted: zh ? '文件已加密，无法预览。' : 'This file is encrypted and cannot be previewed.',
    limits: zh ? '文件大小或内容超出预览限制。' : 'The file exceeds the preview size or content limit.',
    render: zh ? '预览未能打开。可以重试或下载原件。' : 'The preview could not open. Try again or download the original.',
    content: zh ? '部分内容未能显示。' : 'Some content could not be displayed.',
    blocked: zh ? '预览已阻止外部资源。' : 'The preview blocked external resources.',
    missing: zh ? '找不到原件。' : 'The original file could not be found.',
    denied: zh ? '没有权限读取原件。' : 'You do not have permission to read the original.',
    unconfirmed: zh ? '无法确认文件所属的运行环境。请从消息中重新打开链接。' : 'The file runtime could not be confirmed. Open the link again from the message.',
    unavailable: zh ? '此连接未能读取原件。' : 'This connection could not read the original.',
  };
  const actions = <>
    <button type="button" aria-label={labels.reload} title={labels.reload} className="grid h-7 w-7 shrink-0 place-items-center rounded hover:bg-ink/[0.05] touch-input:h-11 touch-input:w-11" onClick={remount}>
      <Icon name="refresh" size={14} />
    </button>
    {readable !== undefined ? <button type="button" className="grid h-7 w-7 shrink-0 place-items-center rounded hover:bg-ink/[0.05] touch-input:h-11 touch-input:w-11 disabled:opacity-40" aria-label={labels.download} title={labels.download} data-download-original disabled={downloading} onClick={() => { void download(); }}><Icon name="arrowDown" size={14} /></button> : null}
    {headerActions}
  </>;
  return <>
    {active && slot.unifiedHead && slot.actionsSlot !== null ? <PreviewHeaderActionsPortal active={active}>{actions}</PreviewHeaderActionsPortal> : (
      <div data-preview-secondary-bar className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-1.5">
        <div className="min-w-0 flex-1"><span className="block truncate font-mono text-[11px] text-ink-faint">{name}</span>{headerSubtitle}</div>
        {actions}
      </div>
    )}
    {ready ? <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-hairline px-2 py-1.5">
      {frame !== undefined && frame.count > 0 ? <div className="flex items-center gap-1 text-ink-soft" data-preview-page-control>
        <button type="button" aria-label={t('preview.previousPage')} className="h-7 w-7 disabled:opacity-40" disabled={frame.page === 1} onClick={() => { send({ type: 'page', page: frame.page - 1 }); }}><Icon name="chevron" size={14} className="mx-auto rotate-180" /></button>
        <form className="flex items-center gap-1 font-mono text-xs" onSubmit={(event) => {
          event.preventDefault();
          const page = Number(new FormData(event.currentTarget).get('page'));
          if (Number.isSafeInteger(page) && page >= 1 && page <= frame.count) send({ type: 'page', page });
        }}><input key={frame.page} name="page" type="number" min={1} max={frame.count} aria-label={labels.jump} defaultValue={frame.page} className="w-14 rounded border border-hairline bg-paper text-center" /><span>/ {frame.count}</span></form>
        <button type="button" aria-label={t('preview.nextPage')} className="h-7 w-7 disabled:opacity-40" disabled={frame.page === frame.count} onClick={() => { send({ type: 'page', page: frame.page + 1 }); }}><Icon name="chevron" size={14} className="mx-auto" /></button>
      </div> : null}
      <DocumentZoomControl zoomPercent={zoom} onZoomChange={updateZoom} />
    </div> : null}
    {fileWriteEpoch !== epoch && readable !== undefined ? <ChangedOnDiskStrip onReload={remount} /> : null}
    {frame?.warnings.map((message) => <p key={message} role="status" className="shrink-0 border-b border-hairline px-3 py-1.5 text-xs text-ink-soft">{message === 'blocked' ? labels.blocked : message.startsWith('page:') ? (zh ? `第 ${message.slice(5)} 页部分内容未能显示。` : `Some content on page ${message.slice(5)} could not be displayed.`) : labels.content}</p>)}
    {downloadError ? <p role="alert" className="px-3 py-2 text-xs text-danger">{labels.downloadError}</p> : null}
    <div className="relative flex min-h-0 flex-1" data-preview-document data-renderer="builtin-office" data-format={format} data-zoom-percent={zoom}>
      {readable?.url !== undefined ? <iframe key={identity} ref={frameRef} src={readable.url} title={name} sandbox="allow-scripts" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'" className="h-full min-h-0 w-full flex-1 border-0" onLoad={(event) => { boot(event.currentTarget); }} /> : null}
      {error !== undefined || readReason !== undefined ? <div className={`${ready ? 'absolute inset-x-0 top-0' : 'absolute inset-0'} flex items-start gap-3 bg-paper p-3`} data-preview-document-failed>
        <p role="alert" className="flex-1 text-xs text-ink-soft">{error !== undefined ? labels[error] : readReason === 'missing' ? labels.missing : readReason === 'permission-denied' ? labels.denied : unconfirmedRuntime ? labels.unconfirmed : labels.unavailable}</p>
        <button type="button" className={SECONDARY_BUTTON} onClick={remount}>{t('preview.tryAgain')}</button>
      </div> : !ready ? <p role="status" className="pointer-events-none absolute inset-0 bg-canvas p-4 text-xs text-ink-soft" data-preview-document-loading>{t('preview.rendering')}</p> : null}
    </div>
  </>;
}
