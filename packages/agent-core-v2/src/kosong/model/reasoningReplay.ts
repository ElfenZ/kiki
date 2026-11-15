import { createHash } from 'node:crypto';
import type { Message } from '#/kosong/contract/message';
import type { Model } from './catalog';

export function reasoningReplayKey(model: Model): string {
  const target = [model.protocol, model.providerName, model.baseUrl?.replace(/\/$/, '') ?? null, model.name];
  return `v1:${createHash('sha256').update(JSON.stringify(target)).digest('hex')}`;
}

export function projectReasoningReplay(history: readonly Message[], model: Model, key: string): readonly Message[] {
  if (model.protocol !== 'anthropic' && model.protocol !== 'openai_responses') return history;
  let result: Message[] | undefined;
  for (let index = 0; index < history.length; index += 1) {
    const message = history[index]!;
    const content = message.content.filter(part => part.type !== 'think' ||
      (part.encrypted === undefined && part.redacted === undefined && (part.reasoningDetails?.length ?? 0) === 0) ||
      part.reasoningReplayKey === key);
    if (content.length === message.content.length) {
      result?.push(message);
      continue;
    }
    result ??= history.slice(0, index);
    if (content.length > 0 || message.role !== 'assistant' || message.toolCalls.length > 0 || (message.tools?.length ?? 0) > 0) {
      result.push({ ...message, content });
    }
  }
  return result ?? history;
}
