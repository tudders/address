import type { Scripted } from './model-gateway';
import { rehearse } from './model-gateway';

// The fake model (agents stage 6): a scripted planner that answers `plan` turns outside production
// when an agent has no key. It proposes actions in exactly the shape a real model is asked for, the
// JSON answer `{ say, actions }` the agents module parses, so the whole action path (propose, the
// gate, the place, the receipts, the meters) runs and can be seen without a model or a key.
//
// It understands two sentences, read from the last user message (the owner's, which ends a turn):
//
//   Create a [public] forum called <title>
//   Post "<body>" in <forum>
//
// Anything else is answered as the stage 3 rehearsal does: plain text, which is a plain reply and
// never acts.

const createForum =
	/^\s*create an? (public |organisation |organization )?forum (?:called|named) ["“']?(.+?)["”']?[.!]?\s*$/i;
const post = /^\s*post ["“](.+?)["”] (?:in|to) ["“']?(.+?)["”']?[.!]?\s*$/is;

/** The last user message, which in a turn is the owner's instruction being answered. */
function lastUserMessage(messages: readonly { role: string; content: string }[]): string {
	return [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
}

export const scriptedPlanner: Scripted = (request) => {
	const said = lastUserMessage(request.messages).trim();

	const forum = createForum.exec(said);
	if (forum) {
		const visibility = forum[1]?.trim().toLowerCase() === 'public' ? 'public' : 'organisation';
		const title = forum[2].trim();
		return {
			text: JSON.stringify({
				say: `Creating the forum ${title}.`,
				actions: [{ tool: 'create_forum', title, visibility }]
			})
		};
	}

	const posting = post.exec(said);
	if (posting) {
		const body = posting[1];
		const place = posting[2].trim();
		return {
			text: JSON.stringify({
				say: `Posting in ${place}.`,
				actions: [{ tool: 'post', place, body }]
			})
		};
	}

	return rehearse(request);
};
