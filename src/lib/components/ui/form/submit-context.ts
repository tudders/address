import { getContext, setContext } from 'svelte';

/**
 * How a submit button learns that the form around it is in flight.
 *
 * Context rather than a prop because the state has to be per-form-instance, and the forms that need
 * it most are inside `{#each}` — one row's Remove button must spin without disabling the other
 * twenty.
 */
const SUBMIT_STATE = Symbol('ui.submit-state');

export interface SubmitState {
	/** True from submit until the action has been applied. */
	readonly submitting: boolean;
}

export function setSubmitState(state: SubmitState): void {
	setContext(SUBMIT_STATE, state);
}

/**
 * Throws rather than returning a default: a `SubmitButton` outside a `SubmitForm` would otherwise
 * render perfectly and simply never show progress, which is invisible in review.
 */
export function getSubmitState(): SubmitState {
	const state = getContext<SubmitState | undefined>(SUBMIT_STATE);
	if (!state) throw new Error('SubmitButton must be used inside a SubmitForm.');
	return state;
}
