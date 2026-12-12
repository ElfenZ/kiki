import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import type { DocumentPreviewResponse, DocumentPreviewSource } from '@kiki/protocol';
import { errorText } from '@kiki/session-core/i18n';

import { useI18n } from '../../i18n';
import type { KikiClient } from '../../lib/client';
import { isPageRejection, rejectedPageCount } from './documentPreview';

type Ready = Extract<DocumentPreviewResponse, { kind: 'ready' }>;
export type OfficePageResponse = Ready & { format: 'docx' | 'pptx'; navigation: Extract<Ready['navigation'], { kind: 'page' }> };

export function officePageResponse(response: DocumentPreviewResponse): OfficePageResponse | undefined {
  return response.kind === 'ready' && response.navigation.kind === 'page' && (response.format === 'docx' || response.format === 'pptx')
    ? response as OfficePageResponse : undefined;
}

export type OfficePage = { kind: 'ready'; url: string } | { kind: 'failed'; message: string };

export function useOfficePages(
  client: KikiClient | undefined,
  sessionId: string | undefined,
  source: DocumentPreviewSource,
  initial: OfficePageResponse | undefined,
  active: boolean,
  scroller: RefObject<HTMLDivElement | null>,
  zoom: number,
) {
  const { t, locale } = useI18n();
  const sourceKey = JSON.stringify(source);
  const stableSource = useMemo(() => JSON.parse(sourceKey) as DocumentPreviewSource, [sourceKey]);
  const scope = useMemo(() => ({
    pages: new Map<number, OfficePage>(),
    flights: new Map<number, AbortController>(),
    count: initial?.navigation.page_count,
    current: initial?.navigation.page ?? 1,
    first: initial?.navigation.page ?? 1,
    last: initial?.navigation.page ?? 1,
    discovered: initial?.navigation.page ?? 1,
    disposed: false,
    jump: undefined as { page: number; top: number } | undefined,
    measure: () => {},
  }), [initial]);
  const [, refresh] = useState(0);
  const count = scope.count;
  const slots = count ?? Math.max(scope.discovered, scope.current + 1);

  useLayoutEffect(() => {
    if (initial === undefined || !active) return;
    const root = scroller.current;
    if (root === null) return;
    const list = root.querySelector<HTMLElement>('[data-office-pages]');
    if (list === null) return;
    const measure = () => {
      const firstPage = list.firstElementChild as HTMLElement | null;
      if (firstPage === null || firstPage.offsetHeight === 0 || root.clientHeight === 0) return;
      const secondPage = firstPage.nextElementSibling as HTMLElement | null;
      const start = firstPage.offsetTop;
      const stride = secondPage === null ? firstPage.offsetHeight : secondPage.offsetTop - start;
      if (stride <= 0) return;
      const top = root.scrollTop - start;
      const bottom = top + root.clientHeight;
      const clamp = (page: number) => Math.max(1, Math.min(slots, page));
      const first = clamp(Math.floor((top - firstPage.offsetHeight) / stride) + 2);
      const last = Math.max(first, clamp(Math.ceil(bottom / stride)));
      if (scope.jump?.top !== root.scrollTop) scope.jump = undefined;
      const current = scope.jump !== undefined ? clamp(scope.jump.page) : clamp(Math.floor((top + Math.min(root.clientHeight, firstPage.offsetHeight) / 2) / stride) + 1);
      if (first === scope.first && last === scope.last && current === scope.current) return;
      scope.first = first;
      scope.last = last;
      scope.current = current;
      refresh((value) => value + 1);
    };
    scope.measure = measure;
    let frame = 0;
    const queueMeasure = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; measure(); });
    };
    measure();
    root.addEventListener('scroll', queueMeasure, { passive: true });
    const observer = new ResizeObserver(queueMeasure);
    observer.observe(root);
    observer.observe(list);
    return () => {
      scope.measure = () => {};
      root.removeEventListener('scroll', queueMeasure);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [active, initial, scope, scroller, slots, zoom]);

  useEffect(() => {
    scope.disposed = false;
    return () => {
      scope.disposed = true;
      for (const abort of scope.flights.values()) abort.abort();
      for (const page of scope.pages.values()) if (page.kind === 'ready') URL.revokeObjectURL(page.url);
      scope.pages.clear();
    };
  }, [scope]);

  useEffect(() => {
    if (initial === undefined || client === undefined || sessionId === undefined) return;
    const first = Math.max(1, scope.first - 1);
    const last = Math.min(slots, scope.last + 1);
    for (const [page, abort] of scope.flights) {
      if (!active || page < first || page > last) abort.abort();
    }
    if (!active) return;

    const load = async (page: number, signal: AbortSignal) => {
      try {
        const response = page === initial.navigation.page ? initial : officePageResponse(await client.documentPreview(sessionId, { source: stableSource, page }, signal));
        if (signal.aborted) return;
        const asset = response?.assets[0];
        if (asset === undefined) throw new Error(t('preview.failed'));
        const { bytes, mime } = await client.readDocumentPreviewAsset(asset.url, signal);
        if (signal.aborted) return;
        scope.pages.set(page, { kind: 'ready', url: URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime })) });
        scope.discovered = Math.max(scope.discovered, page);
        if (response?.navigation.page_count !== undefined) {
          scope.count = Math.min(scope.count ?? Infinity, response.navigation.page_count);
        }
      } catch (error) {
        if (signal.aborted) return;
        const corrected = isPageRejection(error) ? rejectedPageCount(error) : undefined;
        if (corrected !== undefined && corrected < page) {
          scope.count = Math.min(scope.count ?? Infinity, corrected);
          scope.current = Math.min(scope.current, scope.count);
          for (const [loadedPage, entry] of scope.pages) {
            if (loadedPage <= scope.count) continue;
            if (entry.kind === 'ready') URL.revokeObjectURL(entry.url);
            scope.pages.delete(loadedPage);
          }
        } else {
          scope.pages.set(page, { kind: 'failed', message: errorText(locale, error) });
        }
      } finally {
        scope.flights.delete(page);
        if (!scope.disposed) refresh((value) => value + 1);
      }
    };
    const wanted = Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index)
      .toSorted((a, b) => Math.abs(a - scope.current) - Math.abs(b - scope.current));
    for (const page of wanted) {
      if (scope.flights.size >= 2) break;
      if (scope.flights.has(page) || scope.pages.has(page)) continue;
      const abort = new AbortController();
      scope.flights.set(page, abort);
      void load(page, abort.signal);
    }
  });

  function goTo(page: number) {
    const target = Math.min(slots, Math.max(1, page));
    const root = scroller.current;
    if (root === null) return;
    const element = root.querySelector<HTMLElement>(`[data-office-page="${target}"]`);
    if (element === null) return;
    root.scrollTop = element.offsetTop;
    scope.jump = { page: target, top: root.scrollTop };
    scope.current = target;
    scope.measure();
    refresh((value) => value + 1);
  }

  function retry(page: number) {
    scope.pages.delete(page);
    refresh((value) => value + 1);
  }

  return { pages: scope.pages, slots, count, current: scope.current, goTo, retry };
}
