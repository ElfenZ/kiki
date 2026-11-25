/**
 * Which kind of pointer the person is using right now, written to
 * `<html data-input="touch|mouse">` for the `touch-input:` CSS variant.
 *
 * Media queries (`hover`, `pointer`) describe the device Windows reports at
 * launch, and a touch laptop with an external monitor reports them
 * inconsistently, so hover-only controls stayed visible on a mouse. The last
 * pointer event is what actually tells touch from mouse.
 */
export function installInputModality(target: Document = document): () => void {
  const root = target.documentElement;
  root.dataset['input'] = 'mouse';
  const update = (event: PointerEvent) => {
    const next = event.pointerType === 'touch' ? 'touch' : 'mouse';
    if (root.dataset['input'] !== next) root.dataset['input'] = next;
  };
  target.addEventListener('pointerdown', update, { capture: true, passive: true });
  target.addEventListener('pointermove', update, { capture: true, passive: true });
  return () => {
    target.removeEventListener('pointerdown', update, { capture: true });
    target.removeEventListener('pointermove', update, { capture: true });
  };
}
