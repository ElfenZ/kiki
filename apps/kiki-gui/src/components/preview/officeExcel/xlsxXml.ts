import { XlsxError } from './xlsxArchive';

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(text: string): string {
  return text.replaceAll(/&(#x[\da-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);|&/g, (_match, key?: string) => {
    if (!key) throw new XlsxError('invalid');
    if (key[0] !== '#') return entities[key as keyof typeof entities];
    const n = key[1] === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    if (n > 0x10ffff || n === 0 || (n >= 0xd800 && n <= 0xdfff)) throw new XlsxError('invalid');
    return String.fromCodePoint(n);
  });
}

/** Data-only XML reader for the worker. No DTDs/entities beyond XML's built-ins,
 * no DOM, namespace loaders, processing-instruction behavior, or HTML parsing. */
export function parseXml(xml: string): XmlNode {
  const stack: XmlNode[] = [];
  const names: string[] = [];
  const token = /<\/([\w.:-]+)\s*>|<([\w.:-]+)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  const attr = /([\w.:-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
  let root: XmlNode | undefined;
  let nodes = 0;
  let i = 0;
  while (i < xml.length) {
    const parent = stack.at(-1);
    if (xml[i] !== '<') {
      const next = xml.indexOf('<', i);
      const end = next === -1 ? xml.length : next;
      const text = xml.slice(i, end);
      if (parent) parent.text += decodeXml(text);
      else if (text.trim()) throw new XlsxError('invalid');
      i = end;
    } else if (xml.startsWith('<!--', i) || xml.startsWith('<?', i) || xml.startsWith('<![CDATA[', i)) {
      const cdata = xml.startsWith('<![CDATA[', i);
      const comment = xml.startsWith('<!--', i);
      const endToken = cdata ? ']]>' : comment ? '-->' : '?>';
      const start = i + (cdata ? 9 : comment ? 4 : 2);
      const end = xml.indexOf(endToken, start);
      if (end === -1 || (cdata && !parent)) throw new XlsxError('invalid');
      if (cdata && parent) parent.text += xml.slice(start, end);
      i = end + endToken.length;
    } else {
      if (xml.startsWith('<!', i)) throw new XlsxError('invalid');
      token.lastIndex = i;
      const match = token.exec(xml);
      if (!match) throw new XlsxError('invalid');
      i = token.lastIndex;
      if (match[1]) {
        if (names.pop() !== match[1]) throw new XlsxError('invalid');
        stack.pop();
        continue;
      }
      if (++nodes > 200_000 || stack.length >= 64) throw new XlsxError('limit');
      const name = match[2]!;
      const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const [, key, double, single] of match[3]!.matchAll(attr)) {
        if (Object.hasOwn(attrs, key!)) throw new XlsxError('invalid');
        attrs[key!] = decodeXml((double ?? single)!);
      }
      const node: XmlNode = { name: name.slice(name.lastIndexOf(':') + 1), attrs, children: [], text: '' };
      if (parent) parent.children.push(node);
      else if (root) throw new XlsxError('invalid');
      else root = node;
      if (!match[4]) {
        names.push(name);
        stack.push(node);
      }
    }
  }
  if (!root || stack.length > 0) throw new XlsxError('invalid');
  return root;
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((item) => item.name === name);
}

export function children(node: XmlNode | undefined, name: string): XmlNode[] {
  return node?.children.filter((item) => item.name === name) ?? [];
}

export function officeText(text: string): string {
  return text.replaceAll(/_x([\da-fA-F]{4})_/g, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

export function richText(node: XmlNode | undefined): string {
  if (!node) return '';
  return officeText(node.children.map((item) => item.name === 't' ? item.text : item.name === 'r' ? child(item, 't')?.text ?? '' : '').join(''));
}
