/**
 * The Recipe field on a model.
 *
 * Two objects meet here and the field keeps them apart. A Recipe package is
 * something a person reads, compares and edits; a model is something the server
 * stores a reference to. Applying or detaching requests a commit from the model
 * page, where the reference and every pending model edit share one transaction.
 * Installing or browsing a package never writes the model.
 *
 * What the field never does is edit a package on the model's behalf. A bound
 * package's prose is shown read-only here; changing it happens in the author
 * workbench and reaches the model as a new binding, not as a side effect of
 * saving a model field.
 */

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import { errorText } from '@kiki/session-core/i18n';
import { recipeSettingsPath } from '@kiki/session-core/settings';
import { useI18n } from '../../i18n';
import { useRecipeList, useRecipeMutation } from '../../lib/recipeQueries';
import { recipeRevisionShort } from '../../lib/recipes';
import { useConnection } from '../../state/connection';
import { useGuardedNavigate } from '../dirtyGuard';
import { FeedbackLine, type Feedback } from '../controls';
import { RecipeAuthorWorkbench, RecipeForkChoice } from './RecipeAuthorWorkbench';
import { RecipeDetailBody } from './RecipeDetailBody';
import { RecipeStudio } from './RecipeStudio';

const SECONDARY = 'rounded-md border border-hairline bg-paper px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:border-hairline-strong hover:text-ink disabled:cursor-not-allowed disabled:opacity-50';

/** What the field is showing. Selection is a view, not a write. */
type RecipeView =
  | { kind: 'summary' }
  | { kind: 'studio' }
  | { kind: 'author'; installationId: string }
  | { kind: 'fork'; installationId: string };

export function ModelRecipeField({ modelId, modelName, onCommitRecipe, appliedId, appliedRevision, draftId, disabled = false, onDraftChange }: {
  modelId: string;
  /** Named wherever a commit would otherwise be anonymous. */
  modelName: string;
  /** Commit the reference with every pending model edit through the page owner. */
  onCommitRecipe: (recipe: string | null) => Promise<void>;
  /** The bound installation, or undefined when the model has none. */
  appliedId: string | undefined;
  appliedRevision?: string;
  /** Set by the provider editor; null means restore manual on save. */
  draftId?: string | null;
  disabled?: boolean;
  /**
   * Whether a package is being authored with unsaved words.
   *
   * The page owns the leave decision, so the field reports rather than decides:
   * closing the model panel and leaving this editor are the same mistake.
   */
  onDraftChange?: (dirty: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useGuardedNavigate();
  const [view, setView] = useState<RecipeView>({ kind: 'summary' });
  const [forked, setForked] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [authorDirty, setAuthorDirty] = useState(false);
  useEffect(() => { onDraftChange?.(authorDirty); }, [authorDirty, onDraftChange]);
  const listQuery = useRecipeList();
  const installed = listQuery.data ?? [];
  const staged = draftId !== undefined;
  const shownId = staged ? draftId ?? undefined : appliedId;
  const bound = installed.find((entry) => entry.installation_id === shownId);
  const libraryPath = recipeSettingsPath(shownId);
  // A binding whose package is missing must not read as "no Recipe": the model
  // still points at something, and silently presenting that as manual settings
  // would be a false statement about what runs.
  const resolvedBinding = shownId !== undefined && shownId === appliedId && appliedRevision !== undefined;
  const dangling = shownId !== undefined && bound === undefined && !resolvedBinding && listQuery.isSuccess;

  // Apply and detach are explicit commits, owned by the model page so its
  // pending fields and the reference share one revision-checked write.
  const apply = useRecipeMutation(
    (installationId: string) => onCommitRecipe(installationId),
    {
      alsoModelId: modelId,
      onSuccess: () => {
        setView({ kind: 'summary' });
        setFeedback({ tone: 'success', text: t('st.recipe.applied') });
      },
      onError: (error) => {
        setFeedback({ tone: 'error', text: t('st.recipe.applyFailed', { detail: errorText(locale, error) }) });
      },
    },
  );

  const restoreManual = useRecipeMutation(
    (_none: undefined) => onCommitRecipe(null),
    {
      alsoModelId: modelId,
      onSuccess: () => {
        setView({ kind: 'summary' });
        setFeedback({ tone: 'success', text: t('st.recipe.cleared') });
      },
      onError: (error) => {
        setFeedback({ tone: 'error', text: t('st.recipe.applyFailed', { detail: errorText(locale, error) }) });
      },
    },
  );

  const choose = async (installationId: string | null) => {
    if (!staged) {
      if (installationId === null) await restoreManual.mutateAsync(undefined);
      else await apply.mutateAsync(installationId);
      return;
    }
    await onCommitRecipe(installationId);
    setView({ kind: 'summary' });
  };

  if (view.kind === 'studio') {
    return (
      <RecipeStudio
        modelId={modelId}
        modelName={modelName}
        appliedId={appliedId}
        staged={staged}
        selectedBinding={shownId}
        onApply={choose}
        onClose={() => { setView({ kind: 'summary' }); }}
        onCustomize={(installationId) => { setView({ kind: 'fork', installationId }); }}
        onShowManual={() => { void choose(null).catch(() => {}); }}
      />
    );
  }

  if (view.kind === 'author' || view.kind === 'fork') {
    return (
      <>
      <RecipeAuthorRoute
        key={view.installationId}
        installationId={view.installationId}
        // Saving finishes the editing the package was opened for, so it returns
        // to the model row. A fork is not a save and does not come here.
        onSaved={(nextId) => { setView({ kind: 'summary' }); setForked(nextId); setAuthorDirty(false); }}
        onBack={() => { setView({ kind: 'summary' }); setAuthorDirty(false); }}
        onDirtyChange={setAuthorDirty}
        onFeedback={setFeedback}
      />
      <FeedbackLine feedback={feedback} />
      </>
    );
  }

  return (
    <div className="min-w-0 space-y-3" data-model-recipe={modelId}>

      {staged && shownId !== appliedId ? (
        <p className="text-xs leading-5 text-ink-soft" data-recipe-applied-binding>{t('st.modelEditor.recipeApplied', {
          name: installed.find((entry) => entry.installation_id === appliedId)?.name ?? appliedId ?? t('st.modelEditor.recipeManual'),
        })}</p>
      ) : null}
      {listQuery.isError && shownId !== undefined && !resolvedBinding ? (
        <FeedbackLine feedback={{ tone: 'error', text: t('st.recipe.listFailed', { detail: errorText(locale, listQuery.error) }) }} />
      ) : shownId === undefined ? (
        <p className="text-[12px] leading-5 text-ink-soft" data-recipe-state-manual>
          {t(staged && appliedId !== undefined ? 'st.modelEditor.recipeManualAfterSave' : 'st.recipe.manualNotice')}
        </p>
      ) : dangling ? (
        <p role="alert" className="text-[12px] leading-5 text-amber-ink" data-recipe-state-dangling>
          {t('st.recipe.dangling')}
        </p>
      ) : bound === undefined ? resolvedBinding ? (
        <div className="space-y-1" data-recipe-state-bound="applied">
          <p className="break-all text-[13px] text-ink" data-recipe-bound-name>{shownId}</p>
          <p className="font-mono text-[11.5px] text-ink-faint" data-recipe-bound-version>{recipeRevisionShort(appliedRevision)}</p>
        </div>
      ) : null : (
        <div className="space-y-1" data-recipe-state-bound={shownId === appliedId ? 'applied' : 'draft'}>
          {/* The package name is the headline, not its TOML path. */}
          <p className="font-display text-[18px] leading-7 text-ink" data-recipe-bound-name>{bound.name}</p>
          <p className="font-mono text-[11.5px] text-ink-faint" data-recipe-bound-version>
            {bound.version} · {recipeRevisionShort(shownId === appliedId ? appliedRevision ?? bound.revision : bound.revision)} ·{' '}
            {bound.update_mode === 'follow' ? t('st.recipe.modeFollow') : t('st.recipe.modePinned')}
          </p>
          {bound.description === undefined ? null : (
            <p className="text-[12px] leading-5 text-ink-soft">{bound.description}</p>
          )}
          {bound.update_available === true ? (
            <p className="text-[12px] leading-5 text-ink-soft" data-recipe-update-available>
              {t('st.recipe.updateForNewBinding')}
            </p>
          ) : null}
          {bound.last_error !== undefined ? (
            <p className="text-[12px] leading-5 text-amber-ink" data-recipe-update-error>
              {t('st.recipe.updateFailedStillUsing', { version: bound.version, reason: bound.last_error.message })}
            </p>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={SECONDARY} disabled={disabled || apply.isPending}
          data-recipe-open-studio
          onClick={() => { setFeedback(null); setView({ kind: 'studio' }); }}>
          {t(shownId === undefined ? 'st.recipe.choose' : 'st.recipe.changeRecipe')}
        </button>
        {shownId === undefined ? null : (
          <>
            <button type="button" className={SECONDARY}
              data-recipe-open-package
              disabled={disabled}
              onClick={() => { setFeedback(null); setView({ kind: 'author', installationId: shownId }); }}>
              {t('st.recipe.viewRecipe')}
            </button>
            <button type="button" className={SECONDARY} disabled={disabled || restoreManual.isPending}
              data-recipe-restore
              onClick={() => { void choose(null).catch(() => {}); }}>
              {t('st.recipe.restoreManual')}
            </button>
          </>
        )}
        {/*
          The package's own home is one click from the model that uses it. A
          link, not a nested view: the library is where a package is managed
          for every model, and leaving the model editor for it is the point.
        */}
        <Link to={libraryPath} onClick={(event) => {
          if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          void navigate(libraryPath);
        }}
          className="text-[12px] text-ink-soft underline decoration-ink/20 underline-offset-4 hover:text-ink focus-visible:ring-2 focus-visible:ring-selected-ink/40"
          data-recipe-open-library>
          {t('st.recipe.openInLibrary')}
        </Link>
      </div>

      {staged ? <p className="text-xs leading-5 text-ink-soft">{t('st.modelEditor.recipePackageWrites')}</p> : null}
      <FeedbackLine feedback={feedback} />
      {forked === null ? null : (
        <p className="text-[12px] leading-5 text-ink-soft" data-recipe-fork-note>{t('st.recipe.forkNotBound')}</p>
      )}
    </div>
  );
}

/**
 * The route into a package: read it, or fork it when it is read-only.
 *
 * A fork is a separate write from a bind. When it succeeds the workbench opens
 * on the new package and nothing is applied to the model — the author decides
 * what the package says first, and binding stays an explicit later act.
 */
function RecipeAuthorRoute({ installationId, onSaved, onBack, onDirtyChange, onFeedback }: {
  installationId: string;
  /** The package was saved; the editing it was opened for is finished. */
  onSaved: (installationId: string) => void;
  onBack: () => void;
  /** Words typed into the package and not yet saved. */
  onDirtyChange: (dirty: boolean) => void;
  onFeedback: (feedback: Feedback) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useConnection();
  // Once a fork exists the route edits that package, so the source id it came
  // from stops being what this screen is about.
  const [forkedId, setForkedId] = useState<string | null>(null);
  const editingId = forkedId ?? installationId;
  const query = useRecipeDetailQuery(editingId);
  const forkError = (error: unknown) => {
    onFeedback({ tone: 'error', text: t('st.recipe.forkFailed', { detail: errorText(locale, error) }) });
  };

  const fork = useRecipeMutation(
    (mode: 'copy' | 'extend') => client.forkRecipe({
      installation_id: installationId,
      mode,
      id: `${query.data?.summary.manifest_id ?? 'recipe'}-local`,
      name: `${query.data?.summary.name ?? 'Recipe'} (${mode})`,
    }),
    {
      onSuccess: (created) => {
        // Stay on the new package: a fork exists to be edited, and the person
        // has not asked to bind it. Nothing is written to the model here.
        setForkedId(created.summary.installation_id);
      },
      onError: forkError,
    },
  );

  if (query.data === undefined) {
    return (
      <div className="min-w-0 space-y-3" data-recipe-author-route={installationId}>
        {query.isError ? (
          <p role="alert" className="text-[12px] text-danger">
            {errorText(locale, query.error)}
          </p>
        ) : (
          <p role="status" className="text-[12px] text-ink-faint">
            {t('st.recipe.loading')}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {query.isError ? (
            <button
              type="button"
              className={SECONDARY}
              disabled={query.isFetching}
              onClick={() => { void query.refetch(); }}
            >
              {t('common.retry')}
            </button>
          ) : null}
          <button type="button" className={SECONDARY} onClick={onBack}>{t('st.recipe.back')}</button>
        </div>
      </div>
    );
  }

  const detail = query.data;

  if (!detail.editable && forkedId === null) {
    return (
      <div className="min-w-0 space-y-4" data-recipe-author-route={installationId}>
        <RecipeDetailBody detail={detail} />
        <RecipeForkChoice onFork={(mode) => { fork.mutate(mode); }} />
        <button type="button" className={SECONDARY} onClick={onBack}>{t('st.recipe.back')}</button>
      </div>
    );
  }

  return (
    <RecipeAuthorWorkbench
      detail={detail}
      onApplied={(saved, hasDraft) => { if (!hasDraft) onSaved(saved.summary.installation_id); }}
      onBack={onBack}
      onDirtyChange={onDirtyChange}
    />
  );
}

function useRecipeDetailQuery(installationId: string) {
  const { client } = useConnection();
  return useQuery({
    queryKey: ['recipe', installationId],
    queryFn: () => client.getRecipe(installationId),
    retry: false,
  });
}
