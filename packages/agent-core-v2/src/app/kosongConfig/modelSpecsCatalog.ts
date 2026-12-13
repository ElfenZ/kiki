import { modelSpecSchema, type ModelSpec, type ModelSpecsResponse } from '@kiki/protocol';
import { isUsableChatModel } from '@kiki/protocol/catalogImportRules';
import { z } from 'zod';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { registerScopedService, ScopeActivation } from '#/_base/di/scope';
import { isPlainObject } from '#/_base/utils/types';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { LifecycleScope } from '#/app/scopes';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

import { IModelsDevUpstreamService } from './modelsDevUpstream';

const CACHE_KEY = 'model-specs-v1.json';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FAILURE_BACKOFF_MS = 10 * 60 * 1000;

/** Official OpenAI GPT-6.3 Astra model facts: https://developers.openai.com/api/docs/models/gpt-6.3-astra.md */
export const OPENAI_ASTRA_SPEC = {
  id: 'gpt-6.3-astra',
  name: 'GPT-6.3 Astra',
  provider: 'openai',
  context: 1_050_000,
  input: 922_000,
  output: 128_000,
  capabilities: ['image_in', 'audio_in', 'thinking', 'tool_use'],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  source: 'official',
} as const satisfies ModelSpec;

const cacheSchema = z.object({
  specs: z.array(modelSpecSchema.extend({ source: z.literal('models.dev') })).min(1),
  last_success: z.number().int().nonnegative(),
});

const tokenLimit = z.number().int().nonnegative().optional();
const modelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  family: z.string().optional(),
  status: z.string().optional(),
  limit: z.object({ context: tokenLimit, input: tokenLimit, output: tokenLimit }).optional(),
  modalities: z.object({ input: z.array(z.string()).optional(), output: z.array(z.string()).optional() }).optional(),
  tool_call: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  dynamically_loaded_tools: z.boolean().optional(),
  reasoning_options: z.array(z.object({ type: z.string(), values: z.unknown() })).optional(),
});
const effortValuesSchema = z.array(z.string().min(1).nullable());
const openAIAstra = (spec: ModelSpec): boolean =>
  spec.provider === OPENAI_ASTRA_SPEC.provider && spec.id === OPENAI_ASTRA_SPEC.id;

function projectModelsDevSpecs(raw: unknown): ModelSpec[] {
  if (!isPlainObject(raw)) throw new Error('Invalid models.dev directory');
  const specs: ModelSpec[] = [];
  for (const [provider, entry] of Object.entries(raw)) {
    if (provider.length === 0 || !isPlainObject(entry) || (entry['models'] !== undefined && !isPlainObject(entry['models']))) {
      throw new Error('Invalid models.dev provider');
    }
    const seen = new Set<string>();
    for (const value of Object.values(entry['models'] ?? {})) {
      const model = modelSchema.parse(value);
      if (!isUsableChatModel(model) || seen.has(model.id)) continue;
      const capabilities: string[] = [];
      const inputs = model.modalities?.input;
      if (inputs?.includes('image')) capabilities.push('image_in');
      if (inputs?.includes('video')) capabilities.push('video_in');
      if (inputs?.includes('audio')) capabilities.push('audio_in');
      let efforts: string[] | undefined;
      for (const option of model.reasoning_options ?? []) {
        if (option.type !== 'effort') continue;
        const tiers = effortValuesSchema.parse(option.values).filter(
          (effort): effort is string => effort !== null && effort.toLowerCase() !== 'none',
        );
        if (tiers.length > 0) efforts = [...new Set(tiers)];
      }
      if (model.reasoning === true || efforts !== undefined || model.reasoning_options?.some((option) => option.type === 'toggle')) {
        capabilities.push('thinking');
      }
      if (model.tool_call === true) capabilities.push('tool_use');
      if (model.dynamically_loaded_tools === true) capabilities.push('dynamically_loaded_tools');
      const { context, output, input } = model.limit ?? {};
      specs.push({
        id: model.id,
        name: model.name ?? model.id,
        provider,
        context: context || undefined,
        output: output || undefined,
        input: input || undefined,
        capabilities: capabilities.length > 0 ? capabilities : undefined,
        efforts,
        source: 'models.dev',
      });
      seen.add(model.id);
    }
  }
  if (specs.length === 0) throw new Error('Empty models.dev specs directory');
  return specs;
}

export interface IModelSpecsCatalog {
  readonly _serviceBrand: undefined;
  read(): Promise<ModelSpecsResponse>;
  refresh(force: boolean): Promise<ModelSpecsResponse>;
}

export const IModelSpecsCatalog: ServiceIdentifier<IModelSpecsCatalog> =
  createDecorator<IModelSpecsCatalog>('modelSpecsCatalog');

class ModelSpecsCatalog implements IModelSpecsCatalog {
  declare readonly _serviceBrand: undefined;
  private readonly scope: string;
  private initialized: Promise<void> | undefined;
  private inFlight: Promise<void> | undefined;
  private retryAt: number | undefined;
  private lastSuccess: number | null = null;
  private specs: readonly ModelSpec[] = [OPENAI_ASTRA_SPEC];

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IAtomicDocumentStore private readonly documents: IAtomicDocumentStore,
    @IModelsDevUpstreamService private readonly upstream: IModelsDevUpstreamService,
    @IAgentIdentity private readonly identity: IAgentIdentity,
  ) {
    this.scope = bootstrap.scope('cache');
  }

  async read(): Promise<ModelSpecsResponse> {
    await (this.initialized ??= this.loadLocal());
    return this.status();
  }

  async refresh(force: boolean): Promise<ModelSpecsResponse> {
    await (this.initialized ??= this.loadLocal());
    if (this.inFlight === undefined && (force || this.isRefreshDue())) {
      this.inFlight = this.downloadAndPublish().finally(() => {
        this.inFlight = undefined;
      });
    }
    await this.inFlight;
    return this.status();
  }

  private async loadLocal(): Promise<void> {
    try {
      const value = await this.documents.get<unknown>(this.scope, CACHE_KEY);
      const cached = cacheSchema.safeParse(value);
      if (cached.success) {
        this.useSpecs(cached.data.specs);
        this.lastSuccess = cached.data.last_success;
        return;
      }
    } catch {
    }
    try {
      const bundled = this.upstream.builtInCatalog(false);
      if (bundled !== undefined) this.useSpecs(projectModelsDevSpecs(bundled));
    } catch {
    }
  }

  private useSpecs(specs: readonly ModelSpec[]): void {
    this.specs = [OPENAI_ASTRA_SPEC, ...specs.filter((spec) => !openAIAstra(spec))];
  }

  private async downloadAndPublish(): Promise<void> {
    try {
      const { outboundUserAgent } = await this.identity.resolved();
      const specs = projectModelsDevSpecs(await this.upstream.downloadCatalog(outboundUserAgent));
      const lastSuccess = this.upstream.now();
      await this.documents.set(this.scope, CACHE_KEY, { specs, last_success: lastSuccess }, { cooperative: true });
      this.useSpecs(specs);
      this.lastSuccess = lastSuccess;
      this.retryAt = undefined;
    } catch {
      this.retryAt = this.upstream.now() + FAILURE_BACKOFF_MS;
    }
  }

  private isRefreshDue(): boolean {
    const now = this.upstream.now();
    if (this.retryAt !== undefined && now < this.retryAt) return false;
    return this.lastSuccess === null || now < this.lastSuccess || now - this.lastSuccess >= MAX_AGE_MS;
  }

  private status(): ModelSpecsResponse {
    return {
      specs: this.specs,
      last_success: this.lastSuccess,
      failed: this.retryAt !== undefined,
      refreshing: this.inFlight !== undefined,
      refresh_due: this.isRefreshDue(),
    };
  }
}

registerScopedService(
  LifecycleScope.App,
  IModelSpecsCatalog,
  ModelSpecsCatalog,
  ScopeActivation.OnDemand,
  'kosongConfig',
);
