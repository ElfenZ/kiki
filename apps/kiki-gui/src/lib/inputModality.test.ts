// @vitest-environment jsdom

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { currentInputModality, initialInputModality, installInputModality } from './inputModality';

const src = join(import.meta.dirname, '..');
const readCss = (file: string) => readFileSync(join(src, file), 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '');
const flat = (text: string) => text.replaceAll(/\s+/g, '');

it('starts in touch mode only on touch-only devices and switches with actual pointer events', () => {
  const device = (fine: boolean) => ({
    matchMedia: (query: string) => ({ matches: query === '(pointer: coarse)' || fine }) as MediaQueryList,
  });
  expect(initialInputModality(device(false))).toBe('touch');
  expect(initialInputModality(device(true))).toBe('mouse');
  const uninstall = installInputModality();
  try {
    for (const [type, pointerType, modality] of [
      ['pointerdown', 'touch', 'touch'],
      ['pointermove', 'mouse', 'mouse'],
    ]) {
      document.dispatchEvent(Object.assign(new Event(type!), { pointerType }));
      expect(document.documentElement.dataset['input']).toBe(modality);
    }
  } finally {
    uninstall();
    delete document.documentElement.dataset['input'];
  }
});

it('reads the live modality first and falls back to the device default', () => {
  const root = document.documentElement;
  try {
    delete root.dataset['input'];
    expect(currentInputModality()).toBe('mouse');
    root.dataset['input'] = 'touch';
    expect(currentInputModality()).toBe('touch');
    root.dataset['input'] = 'mouse';
    expect(currentInputModality()).toBe('mouse');
  } finally {
    delete root.dataset['input'];
  }
});

it('keeps hover and touch variants tied to actual input, and size rules on device facts', () => {
  const css = flat(readCss('index.css'));
  for (const variant of [
    "@custom-variantpointer-coarse(&:where(html[data-input='touch']*));",
    "@custom-varianttouch-input(&:where(html[data-input='touch']*));",
    "@custom-variantmouse-input(&:where(:root:not([data-input='touch'])*));",
    '@custom-varianthover(&:hover);',
    '@custom-variantdevice-coarse(@media(pointer:coarse)and(not(any-pointer:fine)));',
  ]) expect(css).toContain(variant);
});

it('keeps prose size and hidden scrollbars on touch-only devices so a hybrid laptop never reflows', () => {
  const index = flat(readCss('index.css'));
  expect(index).toContain(
    '@media(pointer:coarse)and(not(any-pointer:fine)){.kiki-md,.kiki-prose,.kiki-user-text{font-size:var(--kiki-prose-font-size,15.5px);}}',
  );
  const scrollStart = index.indexOf(
    "@media(pointer:coarse)and(not(any-pointer:fine)){input,textarea,[contenteditable='true'],.conversation-middle,.conversation-middle*,[data-transcript-scroll],",
  );
  expect(scrollStart).toBeGreaterThan(-1);
  const scrollBlock = index.slice(scrollStart, index.indexOf('}:root{', scrollStart));
  expect(scrollBlock).toContain('scrollbar-width:none;-ms-overflow-style:none;}');
  expect(scrollBlock).toContain('.app-rail*::-webkit-scrollbar{display:none;width:0;height:0;}');
  const newSession = flat(readCss('styles/new-session.css'));
  expect(newSession).toContain(
    '@media(pointer:coarse)and(not(any-pointer:fine)){.kiki-handoff-ghost{font-size:var(--kiki-prose-font-size,15.5px);}}',
  );
});

it('limits device queries in CSS to reviewed layout and platform rules', () => {
  const queries = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.css')).flatMap((file) => (
    [...readCss(file).matchAll(/@media[^{;]*/g)]
      .map(([query]) => flat(query))
      .filter((query) => /(?:hover|pointer):/.test(query))
      .map((query) => `${file.replaceAll('\\', '/')} ${query}`)
  ));
  expect(queries.toSorted()).toEqual([
    'components/markdown/markdown.css @media(pointer:coarse)and(not(any-pointer:fine)),(max-width:639px)',
    'index.css @media(pointer:coarse)',
    'index.css @media(pointer:coarse)',
    'index.css @media(pointer:coarse)and(max-width:639px)',
    'index.css @media(pointer:coarse)and(max-width:639px))',
    'index.css @media(pointer:coarse)and(max-width:639px)and(max-height:600px)',
    'index.css @media(pointer:coarse)and(max-width:767px)',
    'index.css @media(pointer:coarse)and(not(any-pointer:fine))',
    'index.css @media(pointer:coarse)and(not(any-pointer:fine))',
    'index.css @media(pointer:coarse)and(not(any-pointer:fine)))',
    'styles/new-session.css @media(pointer:coarse)and(not(any-pointer:fine))',
  ]);
});
