import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer/browser';
import { MAX_OFFICE_PAGES } from './archive';
import { serveOfficeSandbox } from './bridge';

serveOfficeSandbox('pptx', async ({ root, bytes, zoomPercent, send }) => {
  const scroller = document.createElement('div');
  scroller.className = 'office-slide-scroll';
  scroller.tabIndex = 0;
  const list = document.createElement('div');
  list.className = 'office-slides';
  const tail = document.createElement('div');
  tail.setAttribute('aria-hidden', 'true');
  scroller.append(list, tail);
  root.append(scroller);
  const reportPage = (index: number) => {
    if (viewer.slideCount > 0) send({ type: 'page', page: index + 1, count: viewer.slideCount });
  };
  const viewer = new PptxViewer(list, {
    scrollContainer: scroller,
    externalMedia: 'block',
    pdfjs: false,
    zoomPercent,
    zipLimits: RECOMMENDED_ZIP_LIMITS,
    onSlideChange: reportPage,
    onSlideError: (index) => { send({ type: 'warning', code: 'page', page: index + 1 }); },
    onNodeError: () => { send({ type: 'warning', code: 'content' }); },
  });
  const updateTail = () => {
    const last = list.lastElementChild;
    if (last !== null) tail.style.height = `${Math.max(0, scroller.clientHeight - last.getBoundingClientRect().height - 24)}px`;
  };
  const resize = new ResizeObserver(updateTail);
  resize.observe(scroller);
  resize.observe(list);
  window.addEventListener('pagehide', () => { resize.disconnect(); viewer.destroy(); }, { once: true });
  await viewer.open(bytes, {
    lazySlides: true,
    lazyMedia: true,
    listOptions: { windowed: true, initialSlides: 3, batchSize: 3, overscanViewport: 0.75 },
  });
  if (viewer.slideCount === 0 || viewer.slideCount > MAX_OFFICE_PAGES) throw new Error('Slide count outside preview budget');
  updateTail();
  send({ type: 'ready' });
  reportPage(viewer.currentSlideIndex);
  const warn = () => { send({ type: 'warning', code: 'content' }); };
  return {
    zoom(percent) { void viewer.setZoom(percent).catch(warn); },
    goTo(page) { void viewer.goToSlide(page - 1, { block: 'start', behavior: 'instant' }).catch(warn); },
  };
});
