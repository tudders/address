// What one open chat knows (agents stage 8): the messages it has, the replies being written, and
// where it is in the change feed. It is fed three ways, and they must agree:
//
// - frames from the live socket (`LiveChannel`): messages, status changes, and token previews;
// - the fallback poll of `GET /messages?after=`, only while no socket is open;
// - `GET /messages/latest`, for older pages and for starting over when it has fallen too far behind.
//
// A token preview is never the answer. It is keyed by the message being answered (`causeId`),
// restarted by a higher `attempt`, and gone the moment the stored reply or a refusal arrives.
//
// Kept out of the component so the rules can be tested without a browser.

import type { AgentAddress } from '../domain/agent';
import { liveCloseCodes, liveRules, type LiveFrame } from '../domain/live';
import { isSettled, type Message, type MessageAnswering } from '../domain/message';
import type { LatestMessages } from '../ports/agent-homes';
import type { LiveChannel } from './live-channel.svelte';

/** Poll quickly while a reply is owed, slowly otherwise. Only ever without a socket. */
export const pollMs = { awaiting: 1000, idle: 5000 } as const;

/** The agent's reply to `causeId` as its model writes it. Shown, never stored. */
export interface ReplyPreview {
	readonly causeId: string;
	/** What the reply will be headed with: null for chat, else the mail or webhook it answers. */
	readonly answering: MessageAnswering | null;
	attempt: number;
	seq: number;
	text: string;
}

type WireMessage = Omit<Message, 'createdAt'> & { createdAt: string | Date };
const revive = (message: WireMessage): Message => ({
	...message,
	createdAt: new Date(message.createdAt)
});

const refreshProblem = 'The conversation could not be refreshed. Retrying.';

export interface ChatStateOptions {
	/** The agent's own address: a message from anyone else is a member's. */
	readonly agent: AgentAddress;
	/** The latest messages and the feed's head, from the page's first read. */
	readonly first: LatestMessages;
	readonly live: LiveChannel;
	/** `/api/agents/<id>/messages` and `…/messages/latest`, already resolved. */
	readonly urls: { readonly feed: string; readonly latest: string };
}

export class ChatState {
	messages = $state<Message[]>([]);
	previews = $state<ReplyPreview[]>([]);
	/** The cursor for the page above the oldest message held. Null: this is the start. */
	older = $state<string | null>(null);
	problem = $state<string | null>(null);
	loadingEarlier = $state(false);
	/** Too far behind to catch up: the history is being read again. Nothing else may run meanwhile. */
	#behind = $state(false);

	readonly #agent: AgentAddress;
	readonly #live: LiveChannel;
	readonly #urls: ChatStateOptions['urls'];
	/** The last change this chat has seen. The socket and the poll both continue from it. */
	#cursor: string;
	#polling = false;
	#reloading = false;
	/** A bad cursor was already answered with a fresh history; a second refusal is final. */
	#restarted = false;

	constructor(options: ChatStateOptions) {
		this.#agent = options.agent;
		this.#live = options.live;
		this.#urls = options.urls;
		this.messages = [...options.first.items];
		this.older = options.first.older;
		this.#cursor = options.first.head;
	}

	/** Opens the socket from the head the page loaded with. Returns how to stop listening. */
	start(): () => void {
		const off = this.#live.on({
			frame: (frame) => this.#frame(frame),
			closed: (code) => this.#closed(code)
		});
		this.#live.start(() => this.#cursor);
		return off;
	}

	/** A member's message that no reply, refusal, or failure has settled yet. */
	get awaitingReply(): boolean {
		return this.messages.some(
			(message) => message.author !== this.#agent && !isSettled(message.status)
		);
	}

	/**
	 * How often to poll, or null for not at all: while the socket is open (frames bring everything),
	 * once the viewer may no longer read the conversation, and while the history is being reloaded.
	 */
	get pollMs(): number | null {
		if (this.#behind || this.#live.status === 'open') return null;
		if (this.#live.ended && !this.#live.ended.fallback) return null;
		return this.awaitingReply ? pollMs.awaiting : pollMs.idle;
	}

	/** What stopped the conversation for this viewer, if anything did. */
	get stopped(): { code: number; message: string } | null {
		const ended = this.#live.ended;
		if (!ended || ended.fallback || ended.message === null || this.#behind) return null;
		return { code: ended.code, message: ended.message };
	}

	/** The message a send just stored. A frame may have brought it, and its later states, already. */
	sent(message: Message): void {
		if (!this.messages.some((existing) => existing.id === message.id)) this.#upsert(message);
	}

	/**
	 * The fallback: one page of the change feed after the cursor. More than a page behind is too
	 * far to walk (it grows with how long the viewer was away), so the history starts over instead.
	 */
	async poll(): Promise<void> {
		if (this.#polling || this.pollMs === null) return;
		this.#polling = true;
		try {
			const response = await fetch(
				`${this.#urls.feed}?limit=${liveRules.catchUpMax}&after=${encodeURIComponent(this.#cursor)}`,
				{ headers: { accept: 'application/json' } }
			);
			// A socket that opened meanwhile was given the same cursor: its frames cover this answer,
			// and are newer.
			if (this.pollMs === null) return;
			if (response.status === 400) return void (await this.#reload());
			if (!response.ok) {
				this.problem = refreshProblem;
				return;
			}
			const page = (await response.json()) as { items: WireMessage[]; next: string | null };
			if (this.pollMs === null) return;
			if (page.next) return void (await this.#reload());
			for (const item of page.items) this.#upsert(revive(item));
			this.#cursor = page.items.at(-1)?.cursor ?? this.#cursor;
			if (this.problem === refreshProblem) this.problem = null;
		} catch {
			this.problem = refreshProblem;
		} finally {
			this.#polling = false;
		}
	}

	/** Adds the 50 messages before the oldest one held. */
	async loadEarlier(): Promise<void> {
		const before = this.older;
		if (!before || this.loadingEarlier) return;
		this.loadingEarlier = true;
		try {
			const response = await fetch(
				`${this.#urls.latest}?limit=${liveRules.historyDefault}&before=${encodeURIComponent(before)}`,
				{ headers: { accept: 'application/json' } }
			);
			if (!response.ok) {
				this.problem = 'Earlier messages could not be loaded. Try again.';
				return;
			}
			const page = (await response.json()) as Omit<LatestMessages, 'items'> & {
				items: WireMessage[];
			};
			// The list may have been replaced while this was read; its `older` then is not ours.
			if (this.older !== before) return;
			const held = (id: string) => this.messages.some((message) => message.id === id);
			this.messages.unshift(...page.items.filter((item) => !held(item.id)).map(revive));
			this.older = page.older;
			// `page.head` is not taken: the cursor only moves with changes this chat has applied.
		} catch {
			this.problem = 'Earlier messages could not be loaded. Try again.';
		} finally {
			this.loadingEarlier = false;
		}
	}

	#frame(frame: LiveFrame): void {
		if (frame.type === 'ready') {
			if (!frame.catchUp) return void this.#reload();
			// The changes since the cursor follow as `message` frames, each moving the cursor itself.
			this.#behind = false;
			this.#restarted = false;
			if (this.problem === refreshProblem) this.problem = null;
			return;
		}
		// While the history is being read again, whatever arrives is in that read or after its head.
		if (this.#behind) return;
		if (frame.type === 'message') {
			this.#upsert(frame.message);
			this.#cursor = frame.cursor;
		} else if (frame.type === 'token') {
			this.#token(frame);
		}
	}

	#closed(code: number): void {
		// A preview in flight is lost with its socket. The stored reply arrives as any message does.
		this.previews = [];
		if (code === liveCloseCodes.badRequest && !this.#restarted) void this.#reload();
	}

	#upsert(message: Message): void {
		const index = this.messages.findIndex((existing) => existing.id === message.id);
		if (index === -1) this.messages.push(message);
		else this.messages[index] = message;

		// The stored reply replaces its preview; a member's message refused or failed has no reply.
		const settled =
			message.author === this.#agent
				? message.causeId
				: message.status === 'refused' || message.status === 'failed'
					? message.id
					: null;
		if (settled) this.previews = this.previews.filter((preview) => preview.causeId !== settled);
	}

	#token(frame: Extract<LiveFrame, { type: 'token' }>): void {
		// Never a preview of something already answered.
		if (this.messages.some((m) => m.author === this.#agent && m.causeId === frame.causeId)) return;

		const index = this.previews.findIndex((preview) => preview.causeId === frame.causeId);
		const current = this.previews[index];
		if (current && frame.attempt === current.attempt && frame.seq > current.seq) {
			current.text += frame.text;
			current.seq = frame.seq;
			return;
		}
		// What is left starts a preview: a first frame, the next model's (a higher attempt discards
		// the last one's words), or the same attempt starting over. An older attempt and a repeated
		// frame are dropped. Joining mid-reply shows that words came before.
		if (current && frame.attempt < current.attempt) return;
		if (current && frame.attempt === current.attempt && frame.seq > 0) return;
		const preview: ReplyPreview = {
			causeId: frame.causeId,
			answering: frame.answering,
			attempt: frame.attempt,
			seq: frame.seq,
			text: frame.seq === 0 ? frame.text : `…${frame.text}`
		};
		if (current) this.previews[index] = preview;
		else this.previews.push(preview);
	}

	/**
	 * Starts over from the newest messages: read them, replace the list, and continue from their
	 * head. For a chat more than `catchUpMax` changes behind, and for a cursor the server refused.
	 * Never the document, and never a walk forward through everything missed.
	 */
	async #reload(): Promise<void> {
		if (this.#reloading) return;
		this.#reloading = true;
		this.#behind = true;
		const viaSocket =
			this.#live.status === 'open' || this.#live.ended?.code === liveCloseCodes.badRequest;
		try {
			const response = await fetch(`${this.#urls.latest}?limit=${liveRules.historyDefault}`, {
				headers: { accept: 'application/json' }
			});
			if (!response.ok) throw new Error(`latest answered ${response.status}`);
			const page = (await response.json()) as Omit<LatestMessages, 'items'> & {
				items: WireMessage[];
			};
			this.messages = page.items.map(revive);
			this.previews = [];
			this.older = page.older;
			this.#cursor = page.head;
			this.#behind = false;
			if (this.problem === refreshProblem) this.problem = null;
			if (viaSocket) {
				this.#restarted = this.#live.ended !== null;
				this.#live.reconnect();
			}
		} catch {
			this.problem = refreshProblem;
			// With a socket, try the whole thing again after a wait: the next `ready` or refusal
			// brings us back here. Without one, the next poll does.
			if (viaSocket) this.#live.retry();
			else this.#behind = false;
		} finally {
			this.#reloading = false;
		}
	}
}
