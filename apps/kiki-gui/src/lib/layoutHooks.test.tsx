// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  isCoarsePointer,
  useCoarsePointer,
  useTouchOnlyDevice,
  useVisualViewportHeightVar,
} from './layoutHooks';

const reactActEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

const roots: Root[] = [];
const containers: HTMLDivElement[] = [];

interface MediaState {
  coarse: boolean;
  fine: boolean;
}

/** A matchMedia stand-in whose two pointer queries can change and wake their listeners. */
function installMedia(state: MediaState) {
  const listeners = new Map<string, Set<() => void>>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      if (query === '(pointer: coarse)') return state.coarse;
      if (query === '(any-pointer: fine)') return state.fine;
      return false;
    },
    media: query,
    addEventListener: (event: string, listener: () => void) => {
      if (event !== 'change') return;
      let bucket = listeners.get(query);
      if (bucket === undefined) {
        bucket = new Set();
        listeners.set(query, bucket);
      }
      bucket.add(listener);
    },
    removeEventListener: (event: string, listener: () => void) => {
      if (event === 'change') listeners.get(query)?.delete(listener);
    },
  }));
  return {
    async set(next: Partial<MediaState>): Promise<void> {
      Object.assign(state, next);
      await act(async () => {
        for (const bucket of listeners.values()) {
          for (const listener of [...bucket]) listener();
        }
        await Promise.resolve();
      });
    },
    listenerCount: () => [...listeners.values()].reduce((count, bucket) => count + bucket.size, 0),
  };
}

function mountProbe(useValue: () => boolean): { root: Root; container: HTMLDivElement; read: () => string | null } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  function Probe() {
    return <div data-probe={useValue() ? 'touch' : 'mouse'} />;
  }
  act(() => { root.render(<Probe />); });
  return {
    root,
    container,
    read: () => container.querySelector('[data-probe]')?.getAttribute('data-probe') ?? null,
  };
}

async function setInput(value: 'touch' | 'mouse' | null): Promise<void> {
  await act(async () => {
    if (value === null) delete document.documentElement.dataset['input'];
    else document.documentElement.dataset['input'] = value;
    await Promise.resolve();
  });
}

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset['input'];
  document.documentElement.style.removeProperty('--kiki-ime-height');
  delete document.documentElement.dataset['keyboard'];
  while (roots.length > 0) {
    const root = roots.pop()!;
    if (reactActEnvironment.IS_REACT_ACT_ENVIRONMENT === true) {
      await act(async () => { root.unmount(); });
    } else {
      root.unmount();
    }
  }
  while (containers.length > 0) containers.pop()?.remove();
});

describe('useCoarsePointer follows the live input modality', () => {
  beforeAll(() => { reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true; });
  afterAll(() => { delete reactActEnvironment.IS_REACT_ACT_ENVIRONMENT; });

  it('follows data-input over a coarse-only device and falls back to the device when absent', async () => {
    installMedia({ coarse: true, fine: false });
    const probe = mountProbe(useCoarsePointer);
    expect(probe.read()).toBe('touch');
    expect(isCoarsePointer()).toBe(true);

    await setInput('mouse');
    expect(probe.read()).toBe('mouse');
    expect(isCoarsePointer()).toBe(false);

    await setInput('touch');
    expect(probe.read()).toBe('touch');
    expect(isCoarsePointer()).toBe(true);

    await setInput(null);
    expect(probe.read()).toBe('touch');
    expect(isCoarsePointer()).toBe(true);
  });

  it('keeps a hybrid touch laptop on mouse by device default', async () => {
    installMedia({ coarse: true, fine: true });
    const probe = mountProbe(useCoarsePointer);
    expect(probe.read()).toBe('mouse');
    expect(isCoarsePointer()).toBe(false);
    await setInput('touch');
    expect(probe.read()).toBe('touch');
    await setInput('mouse');
    expect(probe.read()).toBe('mouse');
  });

  it('wakes subscribers when the device pointer queries change without a data-input attribute', async () => {
    const media = installMedia({ coarse: false, fine: false });
    const probe = mountProbe(useCoarsePointer);
    expect(probe.read()).toBe('mouse');

    await media.set({ coarse: true });
    expect(probe.read()).toBe('touch');

    await media.set({ fine: true });
    expect(probe.read()).toBe('mouse');

    await media.set({ fine: false });
    expect(probe.read()).toBe('touch');

    await media.set({ coarse: false });
    expect(probe.read()).toBe('mouse');
  });

  it('disconnects its observer and drops media listeners when the last subscriber unmounts', async () => {
    const media = installMedia({ coarse: true, fine: false });
    const observed: Array<{ target: Node | null; options: MutationObserverInit | undefined }> = [];
    const disconnect = vi.fn();
    class TrackingObserver {
      observe(target: Node, options?: MutationObserverInit): void {
        observed.push({ target, options });
      }
      disconnect(): void {
        disconnect();
      }
      takeRecords(): MutationRecord[] {
        return [];
      }
    }
    vi.stubGlobal('MutationObserver', TrackingObserver);

    const probe = mountProbe(useCoarsePointer);
    expect(observed).toHaveLength(1);
    expect(observed[0]?.target).toBe(document.documentElement);
    expect(observed[0]?.options?.attributeFilter).toEqual(['data-input']);
    expect(disconnect).not.toHaveBeenCalled();

    // Unmount outside the shared cleanup so the disconnect is observable here.
    roots.pop();
    await act(async () => { probe.root.unmount(); });
    containers.pop();
    probe.container.remove();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(media.listenerCount()).toBe(0);
    expect(observed).toHaveLength(1);
  });
});

describe('useTouchOnlyDevice', () => {
  beforeAll(() => { reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true; });
  afterAll(() => { delete reactActEnvironment.IS_REACT_ACT_ENVIRONMENT; });

  it('is true only for a touch-only device and ignores the live input', async () => {
    const media = installMedia({ coarse: true, fine: false });
    const probe = mountProbe(useTouchOnlyDevice);
    expect(probe.read()).toBe('touch');

    // A finger touch does not change the device fact.
    await setInput('touch');
    expect(probe.read()).toBe('touch');
    await setInput('mouse');
    expect(probe.read()).toBe('touch');

    // A touch laptop (touch + any fine pointer) is never touch-only.
    await media.set({ fine: true });
    expect(probe.read()).toBe('mouse');
    await media.set({ fine: false });
    expect(probe.read()).toBe('touch');
    await media.set({ coarse: false });
    expect(probe.read()).toBe('mouse');
    await media.set({ coarse: true });
    expect(probe.read()).toBe('touch');
  });

  it('wakes on a change to either pointer query', async () => {
    const media = installMedia({ coarse: false, fine: true });
    const probe = mountProbe(useTouchOnlyDevice);
    expect(probe.read()).toBe('mouse');
    await media.set({ coarse: true });
    expect(probe.read()).toBe('mouse');
    await media.set({ fine: false });
    expect(probe.read()).toBe('touch');
    await media.set({ coarse: false });
    expect(probe.read()).toBe('mouse');
  });
});

describe('useVisualViewportHeightVar (--kiki-ime-height & touch-drag blur seam)', () => {
  it('subtracts native --kiki-ime-height from reference height and toggles :root[data-keyboard]', async () => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 915 });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    containers.push(container);

    function Probe() {
      useVisualViewportHeightVar();
      return (
        <div>
          <div data-transcript-scroll="">Transcript</div>
          <div data-composer-root="">
            <textarea data-test-input="" />
          </div>
        </div>
      );
    }

    act(() => {
      root.render(<Probe />);
    });

    // Simulate Slice 2 native Android/iOS WindowInsetsAnimation writing --kiki-ime-height
    await act(async () => {
      document.documentElement.style.setProperty('--kiki-ime-height', '398px');
      await Promise.resolve();
    });

    expect(document.documentElement.style.getPropertyValue('--kiki-visual-height')).toBe('517px');
    expect(Object.hasOwn(document.documentElement.dataset, 'keyboard')).toBe(true);

    // 32px downward touch drag inside transcript blurs focused composer textarea
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-test-input]')!;
    const scroller = container.querySelector<HTMLElement>('[data-transcript-scroll]')!;
    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    act(() => {
      scroller.dispatchEvent(
        new TouchEvent('touchstart', {
          bubbles: true,
          touches: [{ clientX: 120, clientY: 200 } as Touch],
        }),
      );
      scroller.dispatchEvent(
        new TouchEvent('touchmove', {
          bubbles: true,
          touches: [{ clientX: 122, clientY: 245 } as Touch],
        }),
      );
    });
    expect(document.activeElement).not.toBe(textarea);

    // Clearing --kiki-ime-height settles data-keyboard after 40ms
    await act(async () => {
      document.documentElement.style.setProperty('--kiki-ime-height', '0px');
      await Promise.resolve();
    });
    expect(Object.hasOwn(document.documentElement.dataset, 'keyboard')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(Object.hasOwn(document.documentElement.dataset, 'keyboard')).toBe(false);
  });
});
