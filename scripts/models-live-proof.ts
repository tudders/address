// Live proof of models stage 1 on a real key (features/models/stage1/docs/contracts.md, "Workstream
// D"): the OpenRouter plug-in's `models.list`, the defaults thinking derives from it, and
// `chat.converse` with a tool and with web search, streamed and not. By hand only: it spends a few
// cents. Bun reads the key from `.env`; it is never printed or written.
//
//   bun scripts/models-live-proof.ts [--out <dir>] [--no-stream]
//
// `--out` writes each raw chat response OpenRouter sent (bodies only, never the request headers that
// carry the key) for recorded-response tests.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createProviderLoader, type ConverseInput } from '$lib/modules/integrations/server';
import {
	createInMemoryThinking,
	isSelectable,
	listedModels,
	tierOf,
	type ModelConnections
} from '$lib/modules/thinking/server';
import { taskKinds } from '$lib/modules/thinking/client';

const option = (name: string) => {
	const at = process.argv.indexOf(`--${name}`);
	return at >= 0 ? process.argv[at + 1] : undefined;
};
const out = option('out');
const streamToo = !process.argv.includes('--no-stream');
if (out) mkdirSync(out, { recursive: true });

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
	console.error('Set OPENROUTER_API_KEY (Bun reads it from .env).');
	process.exit(2);
}

// Keep each chat response body as OpenRouter sent it, for recorded-response tests.
let recorded = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const response = await realFetch(input, init);
	const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
	if (out && url.endsWith('/chat/completions')) {
		const body = await response.clone().text();
		writeFileSync(join(out, `chat-${++recorded}.txt`), body);
		writeFileSync(join(out, `chat-${recorded}.request.json`), String(init?.body ?? ''));
	}
	return response;
}) as typeof fetch;

const organizationId = 'org-live-proof';
const provider = await createProviderLoader(() => undefined)('openrouter');
const context = (onPartial?: (delta: string) => void) => ({
	organizationId,
	connectionId: 'live-proof',
	credentials: { apiKey },
	...(onPartial ? { onPartial } : {})
});

// (a) The list, what an owner can pick from it, and each task's default.
const raw = await provider.operations['models.list'](context(), {});
if (!raw.ok) throw new Error(`models.list failed: ${raw.error.message}`);
const listed = (raw.value as { models: unknown[] }).models.length;
const connections: ModelConnections = {
	converse: async ({ model, messages, maxTokens, reasoning, onPartial }) =>
		provider.operations['chat.converse'](context(onPartial), {
			model,
			messages,
			maxTokens,
			...(reasoning ? { reasoning } : {})
		}),
	listModels: async () => ({ ...raw, provider: 'openrouter' })
};
const selectable = (await listedModels(connections, { organizationId, sealed: 'live' })) ?? [];
const makers = new Set(selectable.map((model) => model.maker));
const tiers = Object.groupBy(selectable, (model) => tierOf(model));
console.info(
	`models.list: ${listed} models; ${selectable.filter(isSelectable).length} selectable, from ` +
		`${makers.size} makers (economy ${tiers.economy?.length ?? 0}, standard ` +
		`${tiers.standard?.length ?? 0}, flagship ${tiers.flagship?.length ?? 0})`
);

const key = { connectionId: 'live-proof', label: 'Live proof' };
const thinking = createInMemoryThinking({
	rehearsal: false,
	connections,
	models: selectable,
	keys: { list: async () => [key], seal: async () => ({ ...key, sealed: 'live' }) }
});
const scope = { organizationId, agent: { id: 'live-proof', name: 'Scout' } };
await thinking.changeSettings({
	scope,
	actor: 'user:live-proof',
	settings: { routes: [], dailyBudgetMicroUsd: 1_000_000 },
	connectionId: key.connectionId
});
const view = await thinking.viewSettings(scope);
for (const task of taskKinds) {
	const route = view.routes.find((entry) => entry.task === task);
	console.info(`  default ${task}: ${route?.default.join(' → ') || '(none)'}`);
}
const reply = view.routes.find((entry) => entry.task === 'reply')?.default[0];
if (!reply) throw new Error('No default for reply.');

// (b) and (c): one tool call, one web search, each without and with streaming.
const converse = async (label: string, input: ConverseInput, stream: boolean) => {
	let pieces = 0;
	const answer = await provider.operations['chat.converse'](
		context(stream ? () => void pieces++ : undefined),
		input
	);
	if (!answer.ok) {
		console.info(`${label}: refused ${answer.error.code}: ${answer.error.message}`);
		return 0;
	}
	const value = answer.value as {
		text: string;
		model: string;
		toolCalls?: unknown[];
		citations?: { url: string; title?: string }[];
		usage: { costUsd?: number; searches?: number; inputTokens: number; outputTokens: number };
	};
	console.info(
		`${label} (${stream ? `streamed, ${pieces} pieces` : 'one body'}) on ${value.model}: ` +
			JSON.stringify({
				text: value.text.slice(0, 160),
				toolCalls: value.toolCalls,
				citations: value.citations?.slice(0, 5),
				citationCount: value.citations?.length ?? 0,
				usage: value.usage
			})
	);
	return value.usage.costUsd ?? 0;
};

const toolInput: ConverseInput = {
	model: reply,
	messages: [{ role: 'user', content: 'What time is it in Tokyo right now? Use the tool.' }],
	maxTokens: 400,
	tools: [
		{
			name: 'get_time',
			description: 'The current time in an IANA time zone.',
			parameters: {
				type: 'object',
				properties: { timeZone: { type: 'string', description: 'IANA zone, e.g. Asia/Tokyo' } },
				required: ['timeZone'],
				additionalProperties: false
			}
		}
	],
	toolChoice: 'required'
};
const searchInput: ConverseInput = {
	model: reply,
	messages: [
		{
			role: 'user',
			content:
				'Search the web: what is the top headline on bbc.co.uk/news today? One sentence, with the source.'
		}
	],
	maxTokens: 600,
	webSearch: { maxResults: 3 }
};

let spent = 0;
spent += await converse('tool call', toolInput, false);
if (streamToo) spent += await converse('tool call', toolInput, true);
spent += await converse('web search', searchInput, false);
if (streamToo) spent += await converse('web search', searchInput, true);
console.info(`cost reported by the provider: $${spent.toFixed(5)}`);
