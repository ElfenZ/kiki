import { useCallback, useMemo, useRef, useState } from 'react';

/**
 * A model picked in an open picker panel and not yet applied. The panel keeps
 * it as a draft so the effort row can follow the picked model; the pick and
 * its effort then commit together when the panel closes (outside click or
 * Enter), and are dropped when Escape closes it.
 */
export interface ModelPickDraft {
  readonly model: string;
  readonly effort: string | undefined;
  readonly touched: boolean;
}

/** The effort levels a switch to the drafted model offers, and what it preselects. */
export interface ModelPickPreview {
  readonly efforts: readonly string[] | undefined;
  readonly defaultEffort: string | undefined;
  readonly effort: string | undefined;
}

/** An effort chosen beside the model pick; `value: undefined` is the explicit default. */
export interface ModelPickEffort {
  readonly value: string | undefined;
}

export type ModelPickResult = void | boolean | 'deferred';

export type ModelPickCommit = (model: string, effort: ModelPickEffort | undefined) => ModelPickResult | Promise<ModelPickResult>;
export type ModelPickPreviewer = (model: string) => ModelPickPreview | undefined;

export interface ModelPickDraftInput {
  readonly commit: ModelPickCommit | undefined;
  readonly preview: ModelPickPreviewer | undefined;
  readonly onCommitted: (model: string, result: ModelPickResult) => void;
  readonly onFailed: (error: unknown) => void;
}

/**
 * - `draft`: a new draft was taken; keep the panel open.
 * - `confirm`: the drafted model was picked again; close the panel to commit.
 * - `direct`: not drafted (feature off, or the model already in effect);
 *   apply the pick the ordinary way.
 */
export type ModelPickOutcome = 'draft' | 'confirm' | 'direct';

export function useModelPickDraft(input: ModelPickDraftInput) {
  const enabled = input.commit !== undefined && input.preview !== undefined;
  const [draft, setDraftState] = useState<ModelPickDraft | undefined>(undefined);
  const draftRef = useRef<ModelPickDraft | undefined>(undefined);
  const inputRef = useRef(input);
  inputRef.current = input;

  const setDraft = useCallback((next: ModelPickDraft | undefined) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const preview = useMemo(
    () => (draft === undefined ? undefined : input.preview?.(draft.model)),
    [draft, input.preview],
  );
  const efforts = draft === undefined ? undefined : (preview?.efforts ?? []);
  const activeEffort = draft === undefined
    ? undefined
    : draft.touched ? draft.effort : (preview?.effort ?? preview?.defaultEffort);

  const pick = useCallback((model: string, committedModel: string | undefined): ModelPickOutcome => {
    if (inputRef.current.commit === undefined || inputRef.current.preview === undefined) return 'direct';
    if (draftRef.current?.model === model) return 'confirm';
    if (model === committedModel) {
      setDraft(undefined);
      return 'direct';
    }
    setDraft({ model, effort: undefined, touched: false });
    return 'draft';
  }, [setDraft]);

  const setEffort = useCallback((value: string | undefined) => {
    const current = draftRef.current;
    if (current !== undefined) setDraft({ ...current, effort: value, touched: true });
  }, [setDraft]);

  const discard = useCallback(() => { setDraft(undefined); }, [setDraft]);

  const handleOpenChange = useCallback((open: boolean, reason: 'dismiss' | 'escape') => {
    if (open) return;
    const pending = draftRef.current;
    if (pending === undefined) return;
    setDraft(undefined);
    if (reason === 'escape') return;
    const { commit, onCommitted, onFailed } = inputRef.current;
    if (commit === undefined) return;
    void (async () => {
      try {
        const result = await commit(pending.model, pending.touched ? { value: pending.effort } : undefined);
        if (result === false) return;
        onCommitted(pending.model, result);
      } catch (error) {
        onFailed(error);
      }
    })();
  }, [setDraft]);

  return { enabled, draft, efforts, activeEffort, pick, setEffort, discard, handleOpenChange };
}
