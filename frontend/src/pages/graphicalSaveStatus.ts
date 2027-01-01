import { useState } from 'react';

/**
 * The Graphic workspace's save status (#1993). It reflects only the workspace's own checked writes:
 * `saved` needs an acknowledged write in this session and nothing outstanding, a draft or a pending
 * confirmation is never shown as saved, and `failed` lasts while the failed write's error is shown.
 */
export type GraphicSaveStatus = 'saved' | 'saving' | 'failed' | 'draft' | 'confirmation';

export interface GraphicSaveState {
  /** Counts writes the server acknowledged with a batch, including those a dialog finished. */
  acknowledgedWrites: number;
  /** A checked write of this workspace is in flight. */
  writing: boolean;
  /** An error of a workspace write is currently shown. */
  failed: boolean;
  /** A consequence confirmation or explicit decision is open. */
  confirmation: boolean;
  /** An unsaved draft (placement, layout, measurements, new area) is open. */
  draft: boolean;
  /** The open Add plants form, if any. */
  form?: string | null;
  /** The open form holds a saved planting; not the case once Undo has taken its first one back. */
  formHoldsPlanting?: boolean;
}

/** What the last finished write left behind. */
export type GraphicWriteOutcome = 'saved' | 'failed' | null;

export function graphicSaveStatus(state: GraphicSaveState, outcome: GraphicWriteOutcome): GraphicSaveStatus | null {
  if (state.writing) return 'saving';
  if (outcome === 'failed' && state.failed) return 'failed';
  if (state.confirmation) return 'confirmation';
  if (state.draft) return 'draft';
  return outcome === 'saved' ? 'saved' : null;
}

/**
 * Derives the status from the authoritative write flags. A write that ends while one of the
 * workspace's write errors is shown failed; one that ends without an error was acknowledged by the
 * server, as is every write counted in `acknowledgedWrites`.
 *
 * `session` covers the whole workspace. `form` is for the Add plants form and claims `saved` only
 * for a write that started while that form was open (#3507).
 */
export function useGraphicSaveStatus(state: GraphicSaveState): {
  session: GraphicSaveStatus | null;
  form: GraphicSaveStatus | null;
} {
  const form = state.form ?? null;
  const [tracked, setTracked] = useState<{
    writing: boolean; acknowledged: number; outcome: GraphicWriteOutcome; writeForm: string | null; savedForm: string | null;
  }>({
    writing: state.writing, acknowledged: state.acknowledgedWrites, outcome: null,
    writeForm: state.writing ? form : null, savedForm: null,
  });
  let current = tracked;
  if (tracked.writing !== state.writing || tracked.acknowledged !== state.acknowledgedWrites) {
    const finished = tracked.writing && !state.writing;
    const outcome = finished && state.failed ? 'failed'
      : finished || tracked.acknowledged !== state.acknowledgedWrites ? 'saved' : tracked.outcome;
    // A write belongs to the form that was open when it started, even if it finishes later.
    const writeForm = tracked.writing ? tracked.writeForm : form;
    const succeeded = !state.writing && outcome === 'saved';
    current = {
      writing: state.writing, acknowledged: state.acknowledgedWrites, outcome, writeForm,
      savedForm: succeeded && writeForm === form ? form : tracked.savedForm,
    };
    setTracked(current);
  } else if (tracked.outcome === 'failed' && !state.failed && !state.writing) {
    // The error was resolved (reloaded or dismissed): the failed change is no longer pending.
    current = { ...tracked, outcome: null };
    setTracked(current);
  }
  const session = graphicSaveStatus(state, current.outcome);
  const savedInForm = form !== null && current.savedForm === form && Boolean(state.formHoldsPlanting);
  return { session, form: session === 'saved' && !savedInForm ? null : session };
}
