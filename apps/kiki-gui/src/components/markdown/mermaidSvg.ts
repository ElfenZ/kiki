/**
 * Mermaid builds its labels through the HTML DOM, so a `<br/>` written in a
 * node comes back as `<br>` and `&nbsp;` stays a named entity. Both are valid
 * HTML and invalid XML, and the rendered diagram is drawn as an `<img>`, whose
 * SVG payload the browser parses as XML: one unclosed tag fails the whole
 * image and leaves a broken-icon box holding the diagram source. Re-serializing
 * the markup as XML closes those tags.
 *
 * The parsed document is inert, so this cannot run a script or load a resource;
 * it only normalizes the markup Mermaid already produced.
 */
export function toXmlSvg(svg: string): string {
  const parsed = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
  return parsed === null ? svg : new XMLSerializer().serializeToString(parsed);
}
