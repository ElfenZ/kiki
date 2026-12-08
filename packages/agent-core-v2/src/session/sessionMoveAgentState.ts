import { autonomousReceiptsKey } from '#/session/subagent/autonomousReceiptOps';
import { produce } from 'immer';
import { promptQueueKey } from '#/agent/prompt/promptService';
import { runtimeBindingKey } from '#/agent/runtimeBinding/runtimeBindingOps';
import { event2FromRecord } from '#/app/event/event2';
import { logicalByteSize, readLogicalBytes } from '#/persistence/coldSegmentLog';
import type { IFileSystemStorageService } from '#/persistence/interface/storage';
import { interactionKey } from '#/session/interaction/interactionOps';
import { expandedStateFolds } from '#/state/state';
import { AGENT_WIRE_RECORD_KEY, isWireRecord } from '#/wire/record';

const keys = [promptQueueKey, interactionKey, runtimeBindingKey, autonomousReceiptsKey] as const;
const reducers = keys.map((key) => ({ key, folds: new Map([...expandedStateFolds(key)].map(([event, fold]) => [event.type, { event, fold }])) }));

export async function readSessionMoveAgentState(storage: IFileSystemStorageService, scope: string): Promise<{ pending: boolean; runtimeId: string } | undefined> {
  const size = await logicalByteSize(storage, scope, AGENT_WIRE_RECORD_KEY);
  if (size === undefined || size > 8 << 20) return undefined;
  const states = keys.map((key) => key.initial());
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let read = 0;
  if (size > 0) for await (const bytes of readLogicalBytes(storage, scope, AGENT_WIRE_RECORD_KEY, { start: 0, end: size - 1 })) {
    read += bytes.length;
    text += decoder.decode(bytes, { stream: true });
  }
  text += decoder.decode();
  if (read !== size) return undefined;
  let unsupported = false;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const record: unknown = JSON.parse(line);
    if (!isWireRecord(record)) return undefined;
    for (const [i, { folds }] of reducers.entries()) {
      const reducer = folds.get(record.type);
      if (reducer === undefined) continue;
      const event = event2FromRecord(reducer.event, record);
      if (event === undefined) return undefined;
      const state = states[i];
      const next = produce(state, (draft) => reducer.fold(draft as never, event as never, {
        silent: true, emit: () => {}, checkpoint: () => {}, clearCheckpoints: () => {},
        undoToCheckpoint: () => { unsupported = true; },
      }));
      states[i] = next;
    }
  }
  if (unsupported) return undefined;
  const queue = states[0] as ReturnType<typeof promptQueueKey.initial>;
  const interactions = states[1] as ReturnType<typeof interactionKey.initial>;
  const binding = states[2] as ReturnType<typeof runtimeBindingKey.initial>;
  const receipts = states[3] as ReturnType<typeof autonomousReceiptsKey.initial>;
  return { pending: (scope.split('/').at(-1) !== 'main' && Object.keys(receipts.pending).length > 0) || (queue.entries.size > 0 || queue.order.length > 0) || [...interactions.values()].some((item) => !item.resolved), runtimeId: binding?.runtimeId ?? 'local' };
}
