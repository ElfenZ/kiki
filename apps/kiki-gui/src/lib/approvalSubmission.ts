import type { ApprovalRequest } from '@kiki/protocol';

function displayOf(request: ApprovalRequest): Record<string, unknown> | undefined {
  const value = request.tool_input_display;
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function isNativeBash(request: ApprovalRequest): boolean {
  return request.tool_name === 'Bash' && request.ssh === undefined
    && (request.command_context !== undefined || displayOf(request)?.['kind'] !== 'external_permission');
}

export function approvalCommand(request: ApprovalRequest): { command: string; cwd?: string } | undefined {
  const display = displayOf(request);
  const command = display?.['command'];
  if (display?.['kind'] !== 'command' || typeof command !== 'string' || command.trim() === '' || command.includes('\0')) return undefined;
  const cwd = display['cwd'];
  return { command, cwd: typeof cwd === 'string' && cwd.trim() !== '' ? cwd : undefined };
}

export function approvalIdentity(request: ApprovalRequest): string {
  return JSON.stringify([request.session_id, request.agent_id, request.approval_id, request.tool_call_id, request.tool_name]);
}

export function canApproveRequest(request: ApprovalRequest, source: 'transcript' | 'rest', pendingContent = false): boolean {
  if (pendingContent && request.tool_name === 'tool') return false;
  if (!isNativeBash(request)) return true;
  const expires = Date.parse(request.expires_at);
  if ((source === 'rest' || request.expires_at !== request.created_at) && Number.isFinite(expires) && expires <= Date.now()) return false;
  if (pendingContent || !request.session_id || !request.agent_id) return false;
  const command = approvalCommand(request)?.command;
  if (command === undefined) return false;
  const length = request.command_context?.length;
  return length === undefined ? source === 'rest' : command.length === length;
}

export function canGrantSession(request: ApprovalRequest): boolean {
  return isNativeBash(request)
    ? request.session_grant === 'exact_command' && request.command_context !== undefined
    : request.session_grant === 'tool';
}

export function persistentApprovalRule(request: ApprovalRequest): string | undefined {
  return request.risk?.kind !== 'dangerous_bash' && request.approval_rule?.trim() ? request.approval_rule : undefined;
}

export function matchingPendingApproval(request: ApprovalRequest, candidates: readonly ApprovalRequest[]): ApprovalRequest | undefined {
  const identity = approvalIdentity(request);
  return candidates.find((candidate) => approvalIdentity(candidate) === identity);
}

export function matchesReviewedApproval(expected: ApprovalRequest, current: ApprovalRequest): boolean {
  if (approvalIdentity(expected) !== approvalIdentity(current) || !canApproveRequest(current, 'rest')) return false;
  if (!isNativeBash(expected)) return true;
  const expectedCommand = approvalCommand(expected);
  const currentCommand = approvalCommand(current);
  return expectedCommand !== undefined && currentCommand !== undefined && expectedCommand.command === currentCommand.command
    && (expected.command_context?.cwd ?? expectedCommand.cwd) === (current.command_context?.cwd ?? currentCommand.cwd)
    && expected.command_context?.runtime === current.command_context?.runtime;
}

/** Check that a full pending REST response continues the request shown in the transcript. */
export function recoverApprovalRequest(expected: ApprovalRequest, candidate: ApprovalRequest | undefined): ApprovalRequest | undefined {
  if (candidate === undefined || !isNativeBash(expected) || approvalIdentity(expected) !== approvalIdentity(candidate)
    || !canApproveRequest(candidate, 'rest')) return undefined;
  const full = approvalCommand(candidate);
  const preview = approvalCommand(expected);
  if (full === undefined || preview !== undefined && !full.command.startsWith(preview.command)) return undefined;
  const context = expected.command_context;
  if (context !== undefined && (full.command.length !== context.length || candidate.command_context?.cwd !== context.cwd
    || candidate.command_context?.runtime !== context.runtime)) return undefined;
  return candidate;
}
