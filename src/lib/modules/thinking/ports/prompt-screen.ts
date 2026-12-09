import type { Screening } from '../domain/prompt';

// "Something must judge whether text is trying to manipulate the agent." A screen is one layer of
// the defence in ADR 0005, not the defence: a clean verdict never makes content an instruction.

export interface PromptScreen {
	/**
	 * Judges one piece of text. Never throws: a screen that fails, times out, or cannot read all of the
	 * text answers `unknown`, and the caller decides what that means.
	 */
	screen(text: string, signal?: AbortSignal): Promise<Screening>;
}
