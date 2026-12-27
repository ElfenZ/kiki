import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ErrorCode, type MessageContent } from '@kiki/protocol';
import {
  buildPromptContent,
  fileMentionFromPathMedia,
  retainedAttachmentsFromContent,
  sameComposerAttachment,
  type ComposerAttachment,
} from '@kiki/session-core/composer';
import { mediaFromContentParts } from '@kiki/session-core/composer/media';
import {
  projectMessageContent,
  type SessionController,
  type StoppedPromptCandidate,
  type UserBlock,
} from '@kiki/session-core/session';
import { API_CODES, extractApiErrorCode, isUnconfirmedTransportError } from '@kiki/session-core/transport';
import { randomUuid } from '@kiki/session-core/util';
import type { TextPresentation } from '@kiki/transcript';

import { useI18n } from '../../i18n';
import { Icon } from '../icons';
import { SeatFileDropContext, useSeatFileDrop } from '../seatFileDrop';
import { EditUserRow } from './EditUserRow';

interface StoppedDisposition {
  readonly candidate: StoppedPromptCandidate;
  /** True while the editor holds the composer seat; false keeps only the offer bar. */
  readonly editing: boolean;
  /**
   * The one send of a retrieved message. Its id never changes while the
   * outcome is open, so the server admits at most one copy of it.
   */
  readonly resend?: { id: string; unconfirmed: boolean };
}

/**
 * What a stop left behind, kept per controller and agent so switching the
 * conversation and back finds the same editor. Memory only: nothing here may
 * reach storage, since the session can be temporary.
 */
const dispositions = new WeakMap<SessionController, Map<string, StoppedDisposition>>();

function readDisposition(controller: SessionController | null, agentId: string): StoppedDisposition | undefined {
  return controller === null ? undefined : dispositions.get(controller)?.get(agentId);
}

function writeDisposition(controller: SessionController, agentId: string, value: StoppedDisposition | undefined): void {
  const agents = dispositions.get(controller) ?? new Map<string, StoppedDisposition>();
  if (value === undefined) agents.delete(agentId);
  else agents.set(agentId, value);
  dispositions.set(controller, agents);
}

/**
 * The attachments to edit, in the order they were sent. Pictures, audio, video
 * and uploaded files keep their sent part untouched. A file the server holds
 * only as a path note comes back as a file mention, as it does in history
 * editing; a note that merely describes one of the other parts adds nothing.
 */
export function stoppedPromptAttachments(candidate: StoppedPromptCandidate): readonly ComposerAttachment[] {
  const content = [...candidate.content];
  const pathOnly = new Map(projectMessageContent(content).media
    .slice(mediaFromContentParts(content).length)
    .map((media) => [media.path, media] as const));
  return content.flatMap((part): readonly ComposerAttachment[] => {
    if (part.type !== 'text') return retainedAttachmentsFromContent([part]);
    return (part.presentation?.spans ?? []).flatMap((span) => {
      const media = span.kind === 'attachment' ? pathOnly.get(span.attachment?.path) : undefined;
      const mention = media === undefined ? undefined : fileMentionFromPathMedia(media);
      if (mention === undefined) return [];
      pathOnly.delete(media!.path);
      return [mention];
    });
  });
}

/**
 * The wire content of the edited message. A file the server had turned into a
 * path note goes back as that very note, so the rerun message keeps its file
 * chip instead of spelling the path out in the body.
 */
export function stoppedPromptContent(
  candidate: StoppedPromptCandidate,
  text: string,
  attachments: readonly ComposerAttachment[],
  presentation?: TextPresentation,
): MessageContent[] | null {
  const notes = new Map<string, MessageContent>();
  for (const part of candidate.content) {
    if (part.type !== 'text') continue;
    for (const span of part.presentation?.spans ?? []) {
      if (span.kind === 'attachment' && span.attachment !== undefined) notes.set(span.attachment.path, part);
    }
  }
  const noteOf = (item: ComposerAttachment) => item.kind === 'file' ? notes.get(item.path) : undefined;
  const typed = buildPromptContent(text, attachments.filter((item) => item.kind === 'file' && noteOf(item) === undefined), presentation) ?? [];
  const rest = attachments.flatMap((item): MessageContent[] => {
    const note = noteOf(item);
    if (note !== undefined) return [note];
    return item.kind === 'file' ? [] : buildPromptContent('', [item]) ?? [];
  });
  const content = [...typed, ...rest];
  return content.length === 0 ? null : content;
}

/** The stopped message as the row editor reads one: the timeline's own projection of the sent content. */
export function stoppedPromptBlock(candidate: StoppedPromptCandidate): UserBlock {
  // A part that is only a generated attachment note is already a chip; keeping
  // it here would leave its separating newlines in the editor.
  const projection = projectMessageContent(candidate.content.filter((part) => part.type !== 'text' ||
    !(part.presentation?.spans ?? []).some((span) => span.kind === 'attachment' && span.start <= 0 && span.end >= part.text.length)));
  return {
    kind: 'user',
    id: `stopped-${candidate.promptId}`,
    text: projection.text,
    presentation: projection.presentation,
    media: projection.media,
    createdAt: '',
    promptId: candidate.promptId,
    userMessageId: candidate.userMessageId ?? candidate.promptId,
  };
}

/** True when the server already holds the send; anything unreadable counts as not yet. */
async function resendArrived(controller: SessionController, promptId: string, agentId: string): Promise<boolean> {
  try {
    await controller.refreshDurablePrompt(promptId, agentId);
    return controller.getDurableIngress().some((item) => item.prompt_id === promptId &&
      item.admission !== 'failed' && item.admission !== 'cancelled');
  } catch {
    // Not found, or a session without saved receipts: the same id settles it.
    return false;
  }
}

export interface StoppedPromptSeatProps {
  readonly controller: SessionController | null;
  readonly sessionId: string;
  readonly agentId: string;
  readonly loadAttachments: (
    block: Pick<UserBlock, 'queuedContent' | 'media'>,
    signal?: AbortSignal,
  ) => Promise<readonly ComposerAttachment[]>;
  /** A turn is running; a new one makes a waiting edit offer obsolete. */
  readonly busy?: boolean;
  /** The composer is holding another edit, so only offer the entry instead of taking the seat. */
  readonly held?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  /** The regular composer. It stays mounted while hidden so its draft and chips survive. */
  readonly children: ReactNode;
}

export function StoppedPromptSeat({
  controller,
  sessionId,
  agentId,
  loadAttachments,
  busy = false,
  held = false,
  disabled = false,
  disabledReason,
  children,
}: StoppedPromptSeatProps) {
  const { t } = useI18n();
  const seatFileDrop = useSeatFileDrop();
  const composerRef = useRef<HTMLDivElement>(null);
  const [, setRevision] = useState(0);
  const disposition = readDisposition(controller, agentId);
  const heldRef = useRef(held);
  heldRef.current = held;

  const update = useCallback((value: StoppedDisposition | undefined) => {
    if (controller === null) return;
    writeDisposition(controller, agentId, value);
    setRevision((revision) => revision + 1);
  }, [controller, agentId]);

  useEffect(() => controller?.subscribeStoppedPrompt?.((candidate) => {
    if (candidate.agentId !== agentId) return;
    // An editor already open (a row, the queue) keeps the floor; offer instead.
    const busyElsewhere = heldRef.current || document.querySelector('[data-edit-editor]') !== null;
    update({
      candidate,
      editing: candidate.kind === 'edit' && !busyElsewhere,
      resend: candidate.kind === 'retrieve' ? { id: randomUuid(), unconfirmed: false } : undefined,
    });
  }), [controller, agentId, update]);

  // The seat stays mounted while the conversation under it changes, so a
  // rising edge only counts within one of them.
  const lastBusy = useRef({ controller, agentId, busy });
  useEffect(() => {
    const previous = lastBusy.current;
    lastBusy.current = { controller, agentId, busy };
    const started = previous.controller === controller && previous.agentId === agentId && busy && !previous.busy;
    const current = readDisposition(controller, agentId);
    if (started && current?.editing === false && current.candidate.kind === 'edit') update(undefined);
  }, [busy, controller, agentId, update]);

  const editing = disposition?.editing === true && !held;
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (editing || !restoreFocus.current) return;
    restoreFocus.current = false;
    composerRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus({ preventScroll: true });
  }, [editing]);

  const candidate = disposition?.candidate;
  const sentRef = useRef(false);
  const block = useMemo(() => candidate === undefined ? undefined : stoppedPromptBlock(candidate), [candidate]);
  const sent = useMemo(() => candidate === undefined ? [] : stoppedPromptAttachments(candidate), [candidate]);
  const loadSent = useCallback(async (_block: UserBlock, signal?: AbortSignal): Promise<readonly ComposerAttachment[]> => {
    const loaded = await loadAttachments({
      queuedContent: candidate?.content.filter((part) => part.type !== 'text') ?? [],
    }, signal);
    return sent.map((item) => loaded.find((other) => sameComposerAttachment(item, other)) ?? item);
  }, [loadAttachments, candidate, sent]);

  const submit = useCallback(async (
    _block: UserBlock,
    text: string,
    attachments: readonly ComposerAttachment[] = [],
    presentation?: TextPresentation,
  ) => {
    if (controller === null || candidate === undefined) return false;
    const content = stoppedPromptContent(candidate, text, attachments, presentation);
    if (content === null) return false;
    if (candidate.kind === 'retrieve') {
      const attempt = readDisposition(controller, agentId)?.resend;
      if (attempt === undefined) return false;
      // An unanswered send is checked before anything is posted again.
      if (attempt.unconfirmed && await resendArrived(controller, attempt.id, agentId)) {
        sentRef.current = true;
        return true;
      }
      let result;
      try {
        result = await controller.sendPrompt({ agentId, text, content, promptId: attempt.id });
      } catch (error) {
        if (extractApiErrorCode(error) === ErrorCode.PROMPT_ID_CONFLICT) {
          sentRef.current = true;
          throw new Error(t('composer.stoppedResend.alreadySent'), { cause: error });
        }
        if (isUnconfirmedTransportError(error)) {
          attempt.unconfirmed = true;
          throw new Error(t('composer.stoppedResend.unknown'), { cause: error });
        }
        throw error;
      }
      if (result.admission === 'failed' || result.admission === 'cancelled') {
        // A settled refusal: nothing was sent, and that id would only replay it.
        attempt.id = randomUuid();
        attempt.unconfirmed = false;
        throw new Error(t('composer.stoppedResend.failed'));
      }
      sentRef.current = true;
      return true;
    }
    try {
      await controller.editStoppedMessage(candidate, { text, content });
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      if (code === API_CODES.SESSION_CURSOR_MISMATCH || code === API_CODES.SESSION_BUSY) {
        throw new Error(t('composer.stoppedEdit.stale'), { cause: error });
      }
      throw error;
    }
    return true;
  }, [controller, candidate, agentId, t]);

  // A successor turn means the original can no longer be replaced; say so
  // before the press rather than after a refused one.
  const superseded = busy && candidate?.kind === 'edit';
  const staleReason = superseded ? t('composer.stoppedEdit.stale') : undefined;
  const rowActions = useMemo(() => ({
    onEditMessage: submit,
    loadEditAttachments: loadSent,
    disabled: disabled || superseded,
    disabledReason: staleReason ?? disabledReason,
  }), [submit, loadSent, disabled, disabledReason, superseded, staleReason]);

  const resend = candidate?.kind === 'retrieve';
  return (
    <>
      {disposition !== undefined && !editing ? (
        <div data-stopped-prompt-offer={disposition.candidate.kind} className="px-3 pb-2 @[560px]/composer-shell:px-6">
          <div className="mx-auto flex w-full max-w-[var(--kiki-chat-content-width,760px)] flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-hairline bg-paper py-1.5 pr-1.5 pl-3">
            <p role="status" className="min-w-0 flex-1 basis-52 text-[12px] leading-snug text-ink-soft">
              {t(resend ? 'composer.stoppedOffer.retrieve' : 'composer.stoppedOffer.edit')}
            </p>
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                data-stopped-prompt-open=""
                disabled={held}
                onClick={() => { update({ ...disposition, editing: true }); }}
                className="h-8 shrink-0 cursor-pointer rounded-full border border-hairline-strong px-3 text-[12px] text-ink transition-colors hover:bg-ink/[0.05] focus-visible:ring-2 focus-visible:ring-selected-ink/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-11"
              >
                {t(resend ? 'composer.stoppedOffer.retrieveAction' : 'composer.stoppedEdit.submit')}
              </button>
              <button
                type="button"
                data-stopped-prompt-dismiss=""
                aria-label={t('composer.stoppedOffer.dismiss')}
                title={t('composer.stoppedOffer.dismiss')}
                onClick={() => { update(undefined); }}
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-faint transition-colors hover:bg-ink/[0.05] hover:text-ink focus-visible:ring-2 focus-visible:ring-selected-ink/50 focus-visible:outline-none pointer-coarse:h-11 pointer-coarse:w-11"
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {editing && block !== undefined && candidate !== undefined ? (
        <div data-stopped-prompt-editor={candidate.kind} className="px-3 pb-3 @[560px]/composer-shell:px-6 @[560px]/composer-shell:pb-5">
          <div className="@container/composer mx-auto w-full max-w-[var(--kiki-chat-content-width,760px)]">
            {staleReason !== undefined ? (
              <p role="status" data-stopped-prompt-stale="" className="mb-1.5 px-1 text-[12px] leading-snug text-amber-ink">{staleReason}</p>
            ) : null}
            <EditUserRow
              key={`${sessionId}:${agentId}:${block.id}`}
              block={block}
              rowActions={rowActions}
              dock={{
                sessionId,
                agentId,
                attachments: sent,
                title: t(resend ? 'composer.stoppedResend.title' : 'composer.stoppedEdit.title'),
                submitLabel: t(resend ? 'composer.stoppedResend.submit' : 'composer.stoppedEdit.submit'),
              }}
              onClose={() => {
                restoreFocus.current = true;
                // Cancelling a retrieval keeps the offer: it is the only way back to that content.
                update(resend && !sentRef.current && disposition !== undefined ? { ...disposition, editing: false } : undefined);
                sentRef.current = false;
              }}
            />
          </div>
        </div>
      ) : null}
      <div ref={composerRef} data-stopped-prompt-composer="" className={editing ? 'hidden' : 'contents'}>
        <SeatFileDropContext.Provider value={editing ? null : seatFileDrop}>{children}</SeatFileDropContext.Provider>
      </div>
    </>
  );
}
