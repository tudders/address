// Client-side state for the operation runner. The form posts through `use:enhance`, so a run never
// navigates: the action result lands here and the component re-renders from it. Kept out of the
// component so the interaction has one owner -- what the operator picked, what is in flight, and
// what came back -- instead of five loose `$state` declarations wired to a page reload.

import type { OperationExecutionReport } from '../domain/execution-report';

/** The action payloads this store understands. Anything else is reported as an unexpected result. */
export type RunnerActionData = {
	report?: OperationExecutionReport;
	runnerSuccess?: string;
	runnerMessage?: string;
};

export type RunnerFeedback = { text: string; failed: boolean };

export class OperationRunner {
	/** Null means "not chosen yet", so the component can fall back to the first available option. */
	chosenConnection = $state<string | null>(null);
	chosenOperation = $state<string | null>(null);
	editedInput = $state<string | null>(null);
	report = $state<OperationExecutionReport | null>(null);
	feedback = $state<RunnerFeedback | null>(null);
	running = $state(false);

	chooseConnection(connectionId: string): void {
		this.chosenConnection = connectionId;
		// The operations belong to the previous connection, so a stale choice must not survive.
		this.chosenOperation = null;
	}

	chooseOperation(operationId: string): void {
		this.chosenOperation = operationId;
	}

	edit(input: string): void {
		this.editedInput = input;
	}

	begin(): void {
		this.running = true;
		this.feedback = null;
	}

	/** Applies one action result. A failed execution is a result, not an error: it is rendered. */
	settle(data: RunnerActionData | null | undefined, failed: boolean): void {
		this.running = false;
		if (data?.report) {
			this.report = data.report;
			this.feedback = null;
			return;
		}
		if (data?.runnerSuccess) {
			this.feedback = { text: data.runnerSuccess, failed: false };
			return;
		}
		this.feedback = {
			text: data?.runnerMessage ?? 'The run did not complete.',
			failed: failed || Boolean(data?.runnerMessage)
		};
	}

	/** A submission that never reached the action -- offline, or the worker died mid-request. */
	abandon(message: string): void {
		this.running = false;
		this.feedback = { text: message, failed: true };
	}
}
