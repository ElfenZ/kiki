// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { toXmlSvg } from './mermaidSvg';

const HTML_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80">',
  '<foreignObject width="200" height="80"><div><p>文档服务器<br>中转</p><p>甲&nbsp;乙</p></div></foreignObject>',
  '</svg>',
].join('');

describe('toXmlSvg', () => {
  it('closes the void tags and named entities Mermaid leaves in HTML labels', () => {
    const xml = toXmlSvg(HTML_SVG);
    expect(xml).toContain('文档服务器');
    expect(xml).toContain('甲');
    expect(new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror')).toBeNull();
  });

  it('keeps a well-formed diagram unchanged apart from serialization', () => {
    const xml = toXmlSvg(HTML_SVG);
    const reparsed = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
    expect(reparsed.getAttribute('viewBox')).toBe('0 0 200 80');
    expect(reparsed.querySelectorAll('foreignObject p')).toHaveLength(2);
  });

  it('passes the markup through when there is no svg element to normalize', () => {
    expect(toXmlSvg('not a diagram')).toBe('not a diagram');
  });
});
