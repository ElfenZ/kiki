type InputModality = 'touch' | 'mouse';

export function initialInputModality(view?: Pick<Window, 'matchMedia'>): InputModality {
  if (typeof view?.matchMedia !== 'function') return 'mouse';
  return view.matchMedia('(pointer: coarse)').matches && !view.matchMedia('(any-pointer: fine)').matches
    ? 'touch'
    : 'mouse';
}

/** The modality the next interaction should follow: the live `data-input`, else the device default. */
export function currentInputModality(target: Document = document): InputModality {
  const live = target.documentElement.dataset['input'];
  if (live === 'touch' || live === 'mouse') return live;
  return initialInputModality(target.defaultView ?? undefined);
}

export function installInputModality(target: Document = document): () => void {
  const root = target.documentElement;
  root.dataset['input'] = initialInputModality(target.defaultView ?? undefined);
  const update = (event: PointerEvent) => {
    if (!event.pointerType) return;
    const next = event.pointerType === 'touch' ? 'touch' : 'mouse';
    if (root.dataset['input'] !== next) root.dataset['input'] = next;
  };
  target.addEventListener('pointerdown', update, { capture: true, passive: true });
  target.addEventListener('pointermove', update, { capture: true, passive: true });
  return () => {
    target.removeEventListener('pointerdown', update, true);
    target.removeEventListener('pointermove', update, true);
  };
}
