const nameOrder = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' });

type OrderedProvider = { name: string; enabled: boolean; id: string };

export function compareProviderOrder(a: OrderedProvider, b: OrderedProvider): number {
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
  return nameOrder.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
