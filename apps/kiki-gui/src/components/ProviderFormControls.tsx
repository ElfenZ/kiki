import { useLayoutEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { DisclosureChevron } from './icons';
import { SMALL_INPUT } from './ui';

export function StepButton({
  direction,
  label,
  disabled,
  onStep,
}: {
  direction: 1 | -1;
  label: string;
  disabled?: boolean;
  onStep: (direction: 1 | -1) => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={() => { onStep(direction); }}
      className="flex w-7 items-center justify-center rounded-md border border-hairline bg-paper text-[13px] text-ink-soft transition-colors hover:border-hairline-strong hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
    >
      {direction === 1 ? '+' : '−'}
    </button>
  );
}

const CONTEXT_UNITS = [
  { id: 'tokens', factor: 1, label: 'tok' },
  { id: 'K', factor: 1_000, label: 'K' },
  { id: 'M', factor: 1_000_000, label: 'M' },
] as const;
type ContextUnit = (typeof CONTEXT_UNITS)[number]['id'];

function autoContextUnit(value: number): ContextUnit {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return 'M';
  if (value >= 1_000 && value % 1_000 === 0) return 'K';
  return 'tokens';
}

/** Context-size stepper: numeric value paired with a tok/K/M unit select. */
export function ContextStepper({
  value,
  onChange,
  ariaLabel,
}: {
  value: number;
  onChange: (value: number) => void;
  ariaLabel: string;
}) {
  const { t } = useI18n();
  const [unit, setUnit] = useState<ContextUnit>(() => autoContextUnit(value));
  const factor = CONTEXT_UNITS.find((candidate) => candidate.id === unit)?.factor ?? 1;
  const shown = Math.round((value / factor) * 1000) / 1000;
  const commit = (display: number) => {
    if (!Number.isFinite(display)) return;
    onChange(Math.max(1, Math.round(display * factor)));
  };
  return (
    <div className="flex items-center gap-1">
      <StepButton direction={-1} label={t('st.stepper.decrease')} onStep={() => { commit(shown - 1); }} />
      <input
        type="number"
        min={0}
        step="any"
        aria-label={ariaLabel}
        className={`${SMALL_INPUT} w-24 text-right`}
        value={shown}
        onChange={(event) => { commit(Number(event.target.value)); }}
      />
      <StepButton direction={1} label={t('st.stepper.increase')} onStep={() => { commit(shown + 1); }} />
      {/* Unit switch: the same raised-paper segmented look as the settings
          pickers, instead of a native select that ignores the theme. */}
      <div role="group" aria-label={t('st.stepper.unitAria')} data-context-unit
        className="ml-1 inline-flex items-center gap-0.5 rounded-md bg-ink/[0.04] p-0.5">
        {CONTEXT_UNITS.map((candidate) => {
          const selected = candidate.id === unit;
          return (
            <button
              key={candidate.id}
              type="button"
              aria-pressed={selected}
              data-context-unit-choice={candidate.id}
              onClick={() => { setUnit(candidate.id); }}
              className={`h-6 min-w-7 rounded-[5px] px-1.5 font-mono text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-selected-ink/40 pointer-coarse:h-9 ${
                selected ? 'bg-panel text-ink shadow-[var(--kiki-sheet-shadow)]' : 'text-ink-soft hover:text-ink'
              }`}
            >
              {candidate.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * "Advanced" disclosure for rarely touched fields. The body stays mounted
 * (only `hidden` toggles), so drafts, dirty flags and field ids survive a
 * collapse and a search hit can still reach a field inside it.
 */
export function AdvancedDisclosure({
  id,
  summary,
  label,
  children,
  defaultOpen = false,
  forceOpen = false,
}: {
  id: string;
  /** Short list of what is inside, e.g. "Capabilities · image policy". */
  summary?: string;
  label?: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  forceOpen?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen || forceOpen);
  useLayoutEffect(() => { if (forceOpen) setOpen(true); }, [forceOpen]);
  return (
    <div data-advanced={id} data-open={open ? 'true' : undefined} className="border-t border-hairline pt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`advanced-${id}`}
        onClick={() => { setOpen((value) => !value); }}
        className="-ml-1 flex min-h-7 w-full items-center gap-1.5 rounded-md px-1 text-left outline-none transition-colors hover:bg-ink/[0.04] focus-visible:ring-2 focus-visible:ring-selected-ink/40"
      >
        <DisclosureChevron open={open} className="text-ink-soft" />
        <span className="text-[12px] font-normal text-ink-soft">{label ?? t('st.advanced.disclosure')}</span>
        {summary !== undefined && !open ? (
          <span className="min-w-0 truncate text-[12px] text-ink-faint">{summary}</span>
        ) : null}
      </button>
      <div id={`advanced-${id}`} hidden={!open} className="space-y-4 pt-3">
        {children}
      </div>
    </div>
  );
}
