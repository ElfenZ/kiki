import { createRoot } from 'react-dom/client';
import { installInputModality } from '../../../lib/inputModality';
import { serveOfficeSandbox } from './bridge';
import type { ExcelPreviewErrorCode } from '../officeExcel/ExcelPreview';

serveOfficeSandbox('xlsx', async ({ root, bytes, locale, zoomPercent, send }) => {
  const { ExcelPreview } = await import('../officeExcel/ExcelPreview');
  const react = createRoot(root);
  const onReady = () => { send({ type: 'ready' }); };
  const onError = (_message: string, code: ExcelPreviewErrorCode) => { send({ type: 'error', code }); };
  const zoom = (percent: number) => {
    react.render(<ExcelPreview bytes={bytes} locale={locale} zoomPercent={percent} onReady={onReady} onError={onError} />);
  };
  const stopInputModality = installInputModality();
  window.addEventListener('pagehide', () => {
    stopInputModality();
    react.unmount();
  }, { once: true });
  zoom(zoomPercent);
  return { zoom };
});
