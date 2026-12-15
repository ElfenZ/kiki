import { useLayoutEffect, useMemo, useState } from 'react';

import type { ApprovalRequest } from '@kiki/protocol';
import type { ApprovalBlock } from '@kiki/session-core/session';
import { approvalIdentity, canApproveRequest, isNativeBash, matchingPendingApproval, recoverApprovalRequest } from '../lib/approvalSubmission';
import { useOptionalConnection } from '../state/connection';
import { useAutomaticContentRead, useContentContinuation, useTranscriptController } from './transcriptDetail';

const ROOTS = ['request'];

export function useApprovalCommand(
  block: ApprovalBlock,
  recoveredRequest?: ApprovalRequest,
  onRecovered?: (request: ApprovalRequest) => void,
) {
  const { request, resolution } = block;
  const connection = useOptionalConnection();
  const controller = useTranscriptController();
  const client = connection?.client;
  const agentId = request.agent_id ?? (block.originUnknown !== true ? block.originAgentId : undefined);
  const undisclosed = request.tool_name === 'tool' && block.requestContentPending === true;
  const native = isNativeBash(request);
  const readRequired = native || undisclosed;
  const source = useMemo(() => readRequired && resolution === undefined && agentId !== undefined
    ? { kind: 'interaction' as const, id: request.approval_id } : undefined,
  [readRequired, resolution, agentId, request.approval_id]);
  const { pending, statusOf } = useContentContinuation(source, ROOTS, agentId);
  const retryContinuation = useAutomaticContentRead(source, ROOTS, agentId);
  const continuing = pending.length > 0 && controller !== undefined && agentId !== undefined
    && !pending.some((ref) => statusOf(ref)?.status === 'error' || controller.isContentRange(agentId, ref));
  const [attempt, setAttempt] = useState(0);
  const [lookup, setLookup] = useState<{ key: string; client: typeof client; request?: ApprovalRequest }>();
  const key = JSON.stringify([connection?.spaceKey, connection?.scopeId, approvalIdentity(request), attempt]);
  const directReady = canApproveRequest(request, 'transcript', pending.length > 0 || block.requestContentPending === true);
  const needsLookup = native && resolution === undefined && !directReady && !continuing;
  const shared = recoverApprovalRequest(request, recoveredRequest);

  useLayoutEffect(() => {
    if (!needsLookup || shared !== undefined || !request.session_id || !request.agent_id || typeof client?.listPendingApprovals !== 'function') return;
    let active = true;
    void client.listPendingApprovals(request.session_id).then((approvals) => {
      if (!active) return;
      const candidate = recoverApprovalRequest(request, matchingPendingApproval(request, approvals));
      setLookup({ key, client, request: candidate });
      if (candidate !== undefined) onRecovered?.(candidate);
    }, () => { if (active) setLookup({ key, client }); });
    return () => { active = false; };
  }, [client, key, needsLookup, request, shared, onRecovered]);

  const currentLookup = lookup?.key === key && lookup.client === client ? lookup : undefined;
  const recovered = !directReady ? shared ?? recoverApprovalRequest(request, currentLookup?.request) : undefined;
  const effective = recovered ?? request;
  const ready = resolution === undefined && (recovered === undefined ? directReady : canApproveRequest(recovered, 'rest'));
  return {
    native,
    undisclosed,
    request: effective,
    source: recovered === undefined ? 'transcript' as const : 'rest' as const,
    ready,
    loading: native && !ready && (continuing || needsLookup && request.agent_id !== undefined && request.session_id !== ''
      && typeof client?.listPendingApprovals === 'function' && currentLookup === undefined),
    retry: () => { retryContinuation(); setAttempt((value) => value + 1); },
  };
}
