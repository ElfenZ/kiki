export function clickApprovalDecision(root: ParentNode, approvalId: string, decision: 'approved' | 'rejected'): void {
  const control = decision === 'approved' ? '[data-approval-approve]' : '[data-approval-reject]';
  for (const container of root.querySelectorAll<HTMLElement>('[data-approval-id], [data-approval-decisions]')) {
    if ((container.dataset['approvalId'] ?? container.dataset['approvalDecisions']) !== approvalId) continue;
    const button = container.querySelector<HTMLButtonElement>(`button${control}:not(:disabled)`);
    if (button === null || button.closest('[hidden], [inert]') !== null) continue;
    button.click();
    return;
  }
}

/** A preview tab label belongs to its selected panel, never the main conversation. */
export function previewApprovalWorkspace(preview: HTMLElement, target: Element | null): HTMLElement | null {
  if (preview.closest('[hidden], [inert]') !== null) return null;
  const panel = preview.querySelector<HTMLElement>('[data-preview-tabpanel]:not([hidden]):not([inert])');
  if (panel === null) return null;
  const tab = target?.closest<HTMLElement>('[data-preview-tab]') ?? null;
  if (tab !== null && (tab.getAttribute('aria-selected') !== 'true' || tab.dataset['previewTab'] !== panel.dataset['previewTabpanel'])) return null;
  const targetPanel = target?.closest('[data-preview-tabpanel]') ?? null;
  if (targetPanel !== null && targetPanel !== panel) return null;
  return panel.querySelector<HTMLElement>('[data-agent-workspace-target]');
}
