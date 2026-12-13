import { Component, createRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { DocxEditor, type DocxEditorRef } from '@eigenpal/docx-editor-react';
import '@eigenpal/docx-editor-react/styles.css';
import { MAX_OFFICE_PAGES } from './archive';
import { serveOfficeSandbox } from './bridge';

class WordBoundary extends Component<{ children: ReactNode; failed: () => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch() { this.props.failed(); }
  override render() { return this.state.failed ? null : this.props.children; }
}

serveOfficeSandbox('docx', async ({ root, bytes, zoomPercent, send }) => {
  const ref = createRef<DocxEditorRef>();
  const react = createRoot(root);
  let ready = false;
  let previous = '';
  let frame = 0;
  let terminal = false;
  const failed = () => { send(ready ? { type: 'warning', code: 'content' } : { type: 'error', code: 'render' }); };
  const update = () => {
    frame = 0;
    if (terminal) return;
    const pages = root.querySelectorAll<HTMLElement>('.paged-editor__pages [data-page-number]');
    if (pages.length === 0 || pages[0]!.getBoundingClientRect().height === 0) return;
    if (pages.length > MAX_OFFICE_PAGES) {
      terminal = true;
      observer.disconnect();
      react.unmount();
      send({ type: 'error', code: 'limits' });
      return;
    }
    if (!ready) { ready = true; send({ type: 'ready' }); }
    const center = root.getBoundingClientRect().height / 3;
    let page = 1;
    for (const [index, item] of pages.entries()) {
      if (item.getBoundingClientRect().top > center) break;
      page = index + 1;
    }
    const key = `${page}:${pages.length}`;
    if (key !== previous) {
      previous = key;
      send({ type: 'page', page, count: pages.length });
    }
  };
  const queue = () => { if (frame === 0) frame = requestAnimationFrame(update); };
  const observer = new MutationObserver(() => {
    for (const editable of root.querySelectorAll('[contenteditable="true"]')) editable.setAttribute('contenteditable', 'false');
    queue();
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable'] });
  root.addEventListener('beforeinput', (event) => { event.preventDefault(); }, true);
  root.addEventListener('drop', (event) => { event.preventDefault(); }, true);
  root.addEventListener('scroll', queue, true);
  window.addEventListener('pagehide', () => {
    terminal = true;
    observer.disconnect();
    cancelAnimationFrame(frame);
    react.unmount();
  }, { once: true });
  let zoom = zoomPercent;
  const resize = new ResizeObserver(() => {
    const first = root.querySelector<HTMLElement>('.paged-editor__pages [data-page-number]');
    const nativeWidth = first?.offsetWidth ?? 816;
    const fit = Math.min(1, Math.max(0.25, (root.clientWidth - 28) / nativeWidth));
    ref.current?.setZoom(fit * zoom / 100);
  });
  resize.observe(root);
  window.addEventListener('pagehide', () => { resize.disconnect(); }, { once: true });
  react.render(
    <WordBoundary failed={failed}>
      <DocxEditor ref={ref} className="office-word" documentBuffer={bytes} readOnly mode="viewing" showToolbar={false}
        showFileOpen={false} showHelpMenu={false} showZoomControl={false} showOutlineButton={false}
        commentsSidebarOpen={false} initialZoom={Math.min(1, Math.max(0.25, (root.clientWidth - 28) / 816)) * zoom / 100}
        onError={failed} />
    </WordBoundary>,
  );
  return {
    zoom(percent) {
      zoom = percent;
      const first = root.querySelector<HTMLElement>('.paged-editor__pages [data-page-number]');
      const fit = Math.min(1, Math.max(0.25, (root.clientWidth - 28) / (first?.offsetWidth ?? 816)));
      ref.current?.setZoom(fit * zoom / 100);
      queue();
    },
    goTo(page) {
      const container = root.querySelector<HTMLElement>('.docx-editor__scroll-container');
      const target = root.querySelector<HTMLElement>(`.paged-editor__pages [data-page-number="${page}"]`);
      if (container !== null && target !== null) {
        container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - 12;
      } else ref.current?.scrollToPage(page);
      queue();
    },
  };
});
