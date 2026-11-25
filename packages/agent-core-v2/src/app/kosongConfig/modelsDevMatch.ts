import type { DiscoveredModel } from '@kiki/protocol';
import { modelsDevModelToCapability, type ModelsDevCatalog } from './modelsDev';

const officialProviders: ReadonlyArray<readonly [RegExp, string]> = [
  [/^gemini/u, 'google'], [/^claude/u, 'anthropic'], [/^(?:gpt|o\d)(?:-|\d|$)/u, 'openai'],
  [/^deepseek/u, 'deepseek'], [/^(?:kimi|moonshot)/u, 'moonshotai'], [/^qwen/u, 'alibaba'], [/^grok/u, 'xai'],
];

function lastSegment(id: string): string {
  return id.trim().toLowerCase().split('/').at(-1) ?? '';
}

function normalizeAlias(id: string): string {
  return id.replaceAll(/(\d)\.(?=\d)/gu, '$1-');
}

export function matchModelsDevModel(catalog: ModelsDevCatalog, remoteId: string): DiscoveredModel | undefined {
  const id = lastSegment(remoteId);
  const deployment = id.replace(/-(?:\d+m|\d+k)$/u, '');
  const effort = /-(low|medium|high|xhigh|max)$/u.exec(deployment)?.[1];
  const base = effort === undefined ? deployment : deployment.slice(0, -(effort.length + 1)).replace(/-(?:\d+m|\d+k)$/u, '');
  const official = officialProviders.find(([pattern]) => pattern.test(base))?.[1];
  const stages = [
    { target: id, normalize: (candidate: string) => candidate, deploymentEffort: undefined },
    { target: normalizeAlias(id), normalize: normalizeAlias, deploymentEffort: undefined },
    { target: normalizeAlias(base), normalize: normalizeAlias, deploymentEffort: effort },
  ];
  for (const { target, normalize, deploymentEffort } of stages) {
    const candidates: Array<{ provider: string; model: DiscoveredModel }> = [];
    for (const [providerId, provider] of Object.entries(catalog)) {
      for (const [key, entry] of Object.entries(provider.models ?? {})) {
        const entryId = entry.id ?? key;
        if (normalize(lastSegment(entryId)) !== target) continue;
        const projected = modelsDevModelToCapability({ ...entry, id: entryId });
        if (projected === undefined) continue;
        const caps = projected.capability;
        const capabilities = ['image_in', 'video_in', 'audio_in', 'thinking', 'tool_use', 'dynamically_loaded_tools'] as const;
        const efforts = entry.reasoning === false ? undefined : projected.supportEfforts ?? (entry.reasoning === true ? ['low', 'medium', 'high'] : undefined);
        candidates.push({
          provider: provider.id ?? providerId,
          model: {
            remote_id: remoteId,
            display_name: projected.name,
            max_context_size: caps.max_context_tokens,
            max_output_size: Number.isSafeInteger(projected.maxOutputSize) ? projected.maxOutputSize : undefined,
            capabilities: capabilities.filter((key) => caps[key] === true),
            support_efforts: efforts === undefined ? undefined : [...efforts],
            default_effort: deploymentEffort !== undefined && efforts?.includes(deploymentEffort) ? deploymentEffort : undefined,
          },
        });
      }
    }
    if (candidates.length === 0) continue;
    const preferred = candidates.filter((candidate) => candidate.provider === official);
    const pool = (preferred.length > 0 ? preferred : candidates).map((candidate) => candidate.model);
    const signature = (model: DiscoveredModel) => JSON.stringify([
      model.max_context_size, model.max_output_size, model.capabilities?.toSorted(),
      model.support_efforts?.toSorted(), model.default_effort,
    ]);
    const first = pool[0];
    if (first === undefined || !pool.every((model) => signature(model) === signature(first))) return undefined;
    return first;
  }
  return undefined;
}
