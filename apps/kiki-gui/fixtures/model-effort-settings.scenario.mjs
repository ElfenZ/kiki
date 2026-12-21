import base from './settings.scenario.mjs';

export default {
  ...base,
  models: base.models.map((model) => model.model === 'fixture/kiki-lite' ? {
    ...model, capabilities: ['thinking', 'tool_use'], support_efforts: ['low', 'medium'],
    usage: { main: { thinking_effort: 'low' } },
  } : model),
};
