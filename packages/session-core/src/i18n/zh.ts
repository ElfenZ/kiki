/**
 * 简体中文词典 — 由 `./domains/zh/` 下的分域模块聚合导出。
 * 新增键请按字典序写入对应域模块，并与 `./domains/en/` 保持键集一致。
 */
import { agentPanelZh } from './domains/zh/agent-panel.ts';
import { capabilitiesZh } from './domains/zh/capabilities.ts';
import { commonZh } from './domains/zh/common.ts';
import { composerZh } from './domains/zh/composer.ts';
import { cronTasksZh } from './domains/zh/cron-tasks.ts';
import { discoveryOnboardingZh } from './domains/zh/discovery-onboarding.ts';
import { memoryZh } from './domains/zh/memory.ts';
import { mobileZh } from './domains/zh/mobile.ts';
import { personaRoomZh } from './domains/zh/persona-room.ts';
import { previewTermZh } from './domains/zh/preview-term.ts';
import { sidebarZh } from './domains/zh/sidebar.ts';
import { stAgentsZh } from './domains/zh/st-agents.ts';
import { stBrowserCuaZh } from './domains/zh/st-browser-cua.ts';
import { stCoreZh } from './domains/zh/st-core.ts';
import { stExtRecipesZh } from './domains/zh/st-ext-recipes.ts';
import { stGovernanceZh } from './domains/zh/st-governance.ts';
import { stImNotifyZh } from './domains/zh/st-im-notify.ts';
import { stSearchZh } from './domains/zh/st-search.ts';
import { stSpacesRemoteZh } from './domains/zh/st-spaces-remote.ts';
import { transcriptZh } from './domains/zh/transcript.ts';
import { usageZh } from './domains/zh/usage.ts';

export const zhDomains = {
  'agent-panel': agentPanelZh,
  'capabilities': capabilitiesZh,
  'common': commonZh,
  'composer': composerZh,
  'cron-tasks': cronTasksZh,
  'discovery-onboarding': discoveryOnboardingZh,
  'memory': memoryZh,
  'mobile': mobileZh,
  'persona-room': personaRoomZh,
  'preview-term': previewTermZh,
  'sidebar': sidebarZh,
  'st-agents': stAgentsZh,
  'st-browser-cua': stBrowserCuaZh,
  'st-core': stCoreZh,
  'st-ext-recipes': stExtRecipesZh,
  'st-governance': stGovernanceZh,
  'st-im-notify': stImNotifyZh,
  'st-search': stSearchZh,
  'st-spaces-remote': stSpacesRemoteZh,
  'transcript': transcriptZh,
  'usage': usageZh,
} as const;

export const zh = {
  'modelPicker.applyDraft': '应用到选中草稿',
  'modelPicker.batchEdit': '批量编辑共同字段 · {count} 个模型',
  'modelPicker.batchHint': '仅修改填写的字段。限制可用档位会保留当前默认档位，协议选项会保留当前生效格式。',
  'modelPicker.candidates': '候选模型',
  'modelPicker.context': '上下文窗口（token）',
  'modelPicker.effort': '将可用思考档位限制为',
  'modelPicker.inherit': '跟随供应商',
  'modelPicker.partial': '已保存 {done} / {total} 项模型变更。待保存的修改仍在。{detail}',
  'modelPicker.progress': '正在保存模型变更：{done} / {total}',
  'modelPicker.removeAll': '全部移除',
  'modelPicker.removeSelected': '移除选中',
  'modelPicker.selected': '已选模型',
  'modelPicker.selectVisible': '全选可见模型',
  'modelPicker.unchanged': '保持不变',
  ...agentPanelZh,
  ...capabilitiesZh,
  ...commonZh,
  ...composerZh,
  ...cronTasksZh,
  ...discoveryOnboardingZh,
  ...memoryZh,
  ...mobileZh,
  ...personaRoomZh,
  ...previewTermZh,
  ...sidebarZh,
  ...stAgentsZh,
  ...stBrowserCuaZh,
  ...stCoreZh,
  ...stExtRecipesZh,
  ...stGovernanceZh,
  ...stImNotifyZh,
  ...stSearchZh,
  ...stSpacesRemoteZh,
  ...transcriptZh,
  ...usageZh,
};
