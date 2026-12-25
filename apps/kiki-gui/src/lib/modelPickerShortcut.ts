/**
 * The `model-picker` shortcut (Ctrl+J by default) for one composer. It opens
 * whichever model entry that composer is actually showing — the execution chip,
 * the compact trigger or the fallback model chip — and hands focus back to
 * where it was once the picker closes.
 *
 * A composer answers its own input; the seated composer also answers from the
 * conversation around it. Other fields, the terminal, open dialogs, IME input
 * and the shortcut recorder keep the keystroke.
 */

import { useEffect, type RefObject } from 'react';

import { findVisibleModelPickerTrigger } from './navigationComposerFocus';
import { isEditableTarget, isImeKeyEvent, matchesShortcutAction } from './shortcuts';
import { anyOverlayOpen } from './uiBusy';

// The execution picker's own panel; the profile picker shares the data
// attribute but holds a path field that must keep its keys.
const OWN_PICKER_PANELS = '[data-select-panel][data-execution-panel], [data-compact-model-sheet]';

/**
 * Sent to the compact trigger, which folds profile and model behind one menu:
 * the shortcut asks for the model options themselves, a click still gets the
 * menu. The trigger reports the picker through `aria-expanded`.
 */
export const OPEN_MODEL_PICKER_EVENT = 'kiki:open-model-picker';

function composerAnswers(root: HTMLElement, target: EventTarget | null): boolean {
  if (root.closest('[inert]') !== null) return false;
  const element = target instanceof Element ? target : null;
  if (element !== null && root.contains(element)) {
    return !isEditableTarget(element) || element.closest('[data-composer]') !== null;
  }
  if (root.closest('[data-composer-seat]') === null || isEditableTarget(element)) return false;
  if (element === null || element === document.body) return true;
  return root.closest('.conversation-center')?.contains(element) === true;
}

export function useModelPickerShortcut(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let observer: MutationObserver | undefined;
    let frame = 0;
    const openFrom = (trigger: HTMLButtonElement) => {
      observer?.disconnect();
      const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      trigger.focus();
      if (trigger.hasAttribute('data-compact-model-sheet-trigger')) trigger.dispatchEvent(new CustomEvent(OPEN_MODEL_PICKER_EVENT));
      else trigger.click();
      observer = new MutationObserver(() => {
        if (trigger.getAttribute('aria-expanded') !== 'false') return;
        observer?.disconnect();
        frame = requestAnimationFrame(() => {
          // A pick can hand off to a confirmation, or the user clicked away:
          // only reclaim focus nobody else has taken.
          const active = document.activeElement;
          if (active !== trigger && active !== document.body && active !== null) return;
          if (origin === null || origin === document.body || !origin.isConnected) trigger.blur();
          else origin.focus({ preventScroll: true });
        });
      });
      observer.observe(trigger, { attributes: true, attributeFilter: ['aria-expanded'] });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const root = rootRef.current;
      if (root === null || event.defaultPrevented || isImeKeyEvent(event)) return;
      if (!matchesShortcutAction(event, 'model-picker')) return;
      // Pressed again inside the open picker: swallow it, or the browser opens
      // its own downloads page over the menu.
      if (event.target instanceof Element && event.target.closest(OWN_PICKER_PANELS) !== null) {
        event.preventDefault();
        return;
      }
      if (anyOverlayOpen() || !composerAnswers(root, event.target)) return;
      const trigger = findVisibleModelPickerTrigger(root);
      if (trigger === undefined) return;
      // Capture phase: this wins over the editor's own key handling.
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) openFrom(trigger);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [rootRef]);
}
