import { useI18n } from '../../i18n';
import { Icon } from '../icons';

export const DOC_ZOOM_MIN = 50;
export const DOC_ZOOM_MAX = 300;
const DOC_ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 250, 300] as const;

export function DocumentZoomControl({
  zoomPercent,
  onZoomChange,
}: {
  readonly zoomPercent: number;
  readonly onZoomChange: (next: number) => void;
}) {
  const { t } = useI18n();
  const stepZoom = (direction: 1 | -1) => {
    const next = direction === 1
      ? DOC_ZOOM_STEPS.find((step) => step > zoomPercent) ?? DOC_ZOOM_MAX
      : DOC_ZOOM_STEPS.toReversed().find((step) => step < zoomPercent) ?? DOC_ZOOM_MIN;
    onZoomChange(next);
  };
  return (
    <span
      role="group"
      aria-label={t('preview.zoomGroup')}
      data-document-zoom-group
      className="flex shrink-0 items-center gap-0.5 rounded-md bg-ink/[0.05] p-0.5 text-[11px]"
    >
      <button
        type="button"
        aria-label={t('media.zoomOut')}
        title={t('media.zoomOut')}
        data-document-zoom-out
        disabled={zoomPercent <= DOC_ZOOM_MIN}
        onClick={() => { stepZoom(-1); }}
        className="flex h-5 w-5 items-center justify-center rounded-[4px] text-ink-faint transition-colors hover:text-ink disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-selected-ink"
      >
        <Icon name="dash" size={12} />
      </button>
      <button
        type="button"
        aria-label={t('preview.zoomFit')}
        title={t('preview.zoomFit')}
        data-document-zoom-reset
        onClick={() => { onZoomChange(100); }}
        className="min-w-[2.75rem] rounded-[4px] px-1 py-0.5 text-center font-mono text-[11px] text-ink-soft transition-colors hover:bg-paper hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-selected-ink"
      >
        {zoomPercent}%
      </button>
      <button
        type="button"
        aria-label={t('media.zoomIn')}
        title={t('media.zoomIn')}
        data-document-zoom-in
        disabled={zoomPercent >= DOC_ZOOM_MAX}
        onClick={() => { stepZoom(1); }}
        className="flex h-5 w-5 items-center justify-center rounded-[4px] text-ink-faint transition-colors hover:text-ink disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-selected-ink"
      >
        <Icon name="plus" size={12} />
      </button>
    </span>
  );
}
