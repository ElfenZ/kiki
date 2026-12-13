const en = {
  available: 'Available models', selected: 'Selected models', search: 'Search available models',
  emptyAvailable: 'Pull models from this connection, or enter a model ID.', emptySearch: 'No available models match.',
  emptySelected: 'No models selected.', manual: 'Model ID', addManual: 'Add ID', addSelected: 'Add selected', more: 'Show more',
  duplicate: 'This model ID is already selected.', detail: 'Model details', back: 'Back to selected models',
  saveId: 'Use this ID', remove: 'Remove model', hidden: 'Hidden from picker',
  changeIdWarning: 'Saved fields may describe the old ID. Keep them, or replace them with the new model’s available specifications. Edits made here stay in place.',
  keepSaved: 'Keep saved values', replaceSaved: 'Apply new specifications',
  limits: 'Token limits', context: 'Context window', input: 'Maximum input', output: 'Maximum output',
  displayName: 'Display name', capabilities: 'Capabilities', efforts: 'Thinking efforts',
  specs: 'Compare model specs', specSearch: 'Search by model ID, name, or vendor', chooseSpec: 'Choose a matching specification',
  noSpec: 'No unique match. Search for the exact model or edit the values below.',
  noSpecResults: 'No specifications match.', noChanges: 'The listed specifications already match.',
  current: 'Current', suggested: 'Suggested', chooseField: 'Apply', fill: 'Fill empty fields', apply: 'Apply checked fields',
  service: 'Provider', manualSource: 'Manual', defaultSource: 'Default', saved: 'Saved', official: 'Official', community: 'models.dev',
  serviceKept: 'Provider value kept', missing: 'Not set', removalNote: 'Saved models are removed only when you save the provider.',
  probeFailed: 'You can still add a model by its ID.',
};
const zh: typeof en = {
  available: '可选模型', selected: '已选模型', search: '搜索可选模型',
  emptyAvailable: '从当前连接获取模型，或手动输入模型 ID。', emptySearch: '没有符合搜索条件的可选模型。',
  emptySelected: '还没有选择模型。', manual: '模型 ID', addManual: '添加 ID', addSelected: '添加所选', more: '显示更多',
  duplicate: '该模型 ID 已在已选列表中。', detail: '模型详情', back: '返回已选模型',
  saveId: '使用此 ID', remove: '移除模型', hidden: '选择器中已隐藏',
  changeIdWarning: '已保存的参数可能对应旧 ID。可保留这些值，或改用新模型可查到的规格。本次手改不会被覆盖。',
  keepSaved: '保留已保存值', replaceSaved: '套用新模型规格',
  limits: 'Token 上限', context: '上下文窗口', input: '最大输入', output: '最大输出',
  displayName: '显示名称', capabilities: '能力', efforts: '思考档位',
  specs: '对照模型规格', specSearch: '按模型 ID、名称或厂商搜索', chooseSpec: '选择匹配的规格',
  noSpec: '没有唯一匹配。可搜索准确型号，或直接编辑下方参数。',
  noSpecResults: '未找到匹配的规格。', noChanges: '已列出的规格与当前值一致。',
  current: '当前值', suggested: '建议值', chooseField: '套用', fill: '补齐空项', apply: '套用勾选项',
  service: '服务方', manualSource: '手填', defaultSource: '默认值', saved: '已保存', official: '官方', community: 'models.dev',
  serviceKept: '保留服务方值', missing: '未设置', removalNote: '保存供应商后才会删除已保存的模型。',
  probeFailed: '仍可按模型 ID 手动添加。',
};

export const providerModelMessages = (locale: string) => locale === 'zh' ? zh : en;
export type ProviderModelMessages = typeof en;
