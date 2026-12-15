const en = {
  selected: 'Added models', available: 'Provider models', modelLists: 'Model lists', availableShort: 'Available', addedShort: 'Added',
  selectionCount: (selected: number, total: number) => `${selected} selected / ${total} total`,
  fetch: 'Get models', fetching: 'Fetching models…', search: 'Search models or enter an ID', fetchOrEnter: 'Fetch the list or enter a model ID.', emptySearch: 'No models match your search.',
  emptySelected: 'No models added yet.', manual: 'Model ID', addManual: 'Add ID', addMatched: 'Add', addResult: (id: string) => `Add ${id}`,
  ambiguousSearch: 'Multiple models share this name. Select the ID you want in the results.',
  chooseSearchResult: 'Select a model from the results, or enter a full model ID.', more: 'Show more',
  duplicate: 'This model ID has already been added.',
  reservedId: 'A saved model already uses this ID as its local name. Undo its removal if needed, then change its model ID back here.',
  detail: 'Model details', closeDetail: 'Collapse',
  saveId: 'Use this ID', remove: 'Remove', removeModel: (name: string) => `Remove ${name}`, removed: 'Removed', undo: 'Undo',
  hidden: 'Hidden from chats', noModels: 'No models found.',
  setDefault: 'Set as default', defaultModel: 'Default model', basic: 'Basic settings', advanced: 'Advanced settings',
  changeIdWarning: 'Saved fields may describe the old ID. Keep them, or replace them with the new model’s available specifications. Edits made here stay in place.',
  keepSaved: 'Keep saved values', replaceSaved: 'Apply new specifications',
  limits: 'Capacity', context: 'Context window', input: 'Maximum input', output: 'Maximum output',
  displayName: 'Display name', capabilities: 'Capabilities', efforts: 'Thinking effort', customItem: 'Add a custom item',
  fillCount: (count: number) => `${count} ${count === 1 ? 'field' : 'fields'} can be filled`,
  differenceCount: (count: number) => `${count} ${count === 1 ? 'field differs' : 'fields differ'} from the reference specs`,
  inspectSpec: 'Review and fill', viewDifferences: 'View differences', searchOtherSpecs: 'Change specs', searchSpec: 'Search specs', specSearch: 'Search by model ID, name, or vendor', chooseSpec: 'Choose a matching specification',
  noSpec: 'No reference specs found.',
  noSpecResults: 'No specifications match.', noChanges: 'Compared fields match', noComparableFields: 'No fields to compare',
  missingCapacity: (fields: string) => `Reference does not provide: ${fields}`, capacitySeparator: ', ',
  current: 'Current', suggested: 'Suggested', chooseField: 'Apply', fill: 'Fill empty fields', apply: 'Apply checked fields',
  service: 'Provider', manualSource: 'Manual', defaultSource: 'Default', saved: 'Saved', official: 'Official', community: 'models.dev',
  serviceKept: 'Provider value kept', missing: 'Not set',
  probeFailed: 'You can still add a model by its ID.',
};
const zh: typeof en = {
  selected: '已添加模型', available: '供应商模型', modelLists: '模型列表', availableShort: '可选', addedShort: '已添加',
  selectionCount: (selected: number, total: number) => `已选 ${selected} / ${total}`,
  fetch: '获取模型', fetching: '正在获取…', search: '搜索模型或输入 ID', fetchOrEnter: '获取模型列表，或输入模型 ID。', emptySearch: '没有符合搜索条件的模型。',
  emptySelected: '还没有添加模型。', manual: '模型 ID', addManual: '添加 ID', addMatched: '添加', addResult: (id: string) => `添加 ${id}`,
  ambiguousSearch: '有多个同名模型，请在结果中按 ID 勾选。',
  chooseSearchResult: '请勾选搜索结果，或输入完整模型 ID。', more: '显示更多',
  duplicate: '该模型 ID 已添加。',
  reservedId: '已有模型占用这个 ID 对应的本地名称。如已移除，请先撤销，再把原模型的 ID 改回此值。',
  detail: '模型详情', closeDetail: '收起',
  saveId: '使用此 ID', remove: '移除', removeModel: (name: string) => `移除 ${name}`, removed: '已移除', undo: '撤销',
  hidden: '在对话中不可选', noModels: '没有找到模型。',
  setDefault: '设为默认', defaultModel: '默认模型', basic: '基础设置', advanced: '高级设置',
  changeIdWarning: '已保存的参数可能对应旧 ID。可保留这些值，或改用新模型可查到的规格。本次手改不会被覆盖。',
  keepSaved: '保留已保存值', replaceSaved: '套用新模型规格',
  limits: '容量', context: '上下文窗口', input: '最大输入', output: '最大输出',
  displayName: '显示名称', capabilities: '能力', efforts: '思考强度', customItem: '添加自定义项',
  fillCount: (count: number) => `有 ${count} 项参数可补全`,
  differenceCount: (count: number) => `有 ${count} 项参数与参考规格不同`,
  inspectSpec: '查看并补全', viewDifferences: '查看差异', searchOtherSpecs: '更换规格', searchSpec: '搜索规格', specSearch: '按模型 ID、名称或厂商搜索', chooseSpec: '选择匹配的规格',
  noSpec: '没有找到参考规格。',
  noSpecResults: '未找到匹配的规格。', noChanges: '已对照字段一致', noComparableFields: '没有可对照字段',
  missingCapacity: (fields: string) => `参考未提供：${fields}`, capacitySeparator: '、',
  current: '当前值', suggested: '建议值', chooseField: '套用', fill: '补齐空项', apply: '套用勾选项',
  service: '服务方', manualSource: '手填', defaultSource: '默认值', saved: '已保存', official: '官方', community: 'models.dev',
  serviceKept: '保留服务方值', missing: '未设置',
  probeFailed: '仍可按模型 ID 手动添加。',
};

export const providerModelMessages = (locale: string) => locale.startsWith('zh') ? zh : en;
export type ProviderModelMessages = typeof en;

const CAPABILITY_LABELS = {
  thinking: ['思考', 'Thinking'],
  always_thinking: ['始终思考', 'Always thinks'],
  tool_use: ['工具调用', 'Tool calls'],
  image_in: ['图片输入', 'Image input'],
  video_in: ['视频输入', 'Video input'],
  audio_in: ['音频输入', 'Audio input'],
  dynamically_loaded_tools: ['动态加载工具', 'Dynamically loaded tools'],
} as const;

export function providerCapabilityLabel(value: string, locale: string): string {
  const labels = CAPABILITY_LABELS[value as keyof typeof CAPABILITY_LABELS];
  return labels?.[locale.startsWith('zh') ? 0 : 1] ?? value;
}
