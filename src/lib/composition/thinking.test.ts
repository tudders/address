import { describe, expect, it } from 'vitest';

import {
	createInMemoryConnectionRepository,
	createInMemoryCredentialVault,
	createProviderLoader,
	providersWith
} from '$lib/modules/integrations/server';
import {
	createInMemoryThinking,
	type ToolCall,
	type ToolDefinition,
	type ToolStep
} from '$lib/modules/thinking/server';
import { modelKeysFrom, thinksWith } from './thinking';

// Recall R2, seams 1 and 2 end to end: a thought with tools on an agent's sealed key, through
// composition's wiring, the integrations executor (which holds every message to the shared schema),
// and a real provider plug-in. The provider is `test-models-a`, steered by its key to call `claims`
// (`_test-models/provider.ts`), so no request leaves the process.

const organizationId = 'org-1';
const scout = { id: 'agent-scout', name: 'Scout' };
const testRun = (key: string) => (key === 'APP_ENV' ? 'test' : undefined);

const claims: ToolDefinition = {
	name: 'claims',
	description: 'Dated facts you remember about one thing.',
	parameters: { type: 'object', properties: { subject: { type: 'string' } } }
};

async function scoutOn(apiKey: string) {
	const repository = createInMemoryConnectionRepository([
		{
			id: 'conn-1',
			organizationId,
			providerId: 'test-models-a',
			externalAccountId: null,
			displayName: 'Test models',
			authMode: 'api-key',
			credentialRef: 'cred-1',
			grantedScopes: [],
			status: 'active',
			expiresAt: null,
			refreshAfter: null,
			createdBy: 'sam',
			createdAt: '2026-12-15T00:00:00Z',
			updatedAt: '2026-12-15T00:00:00Z'
		}
	]);
	const keys = modelKeysFrom({
		repository,
		vault: () => createInMemoryCredentialVault({ 'cred-1': { apiKey } }),
		loadProvider: createProviderLoader(testRun),
		providers: providersWith(thinksWith, testRun)
	});
	const thinking = createInMemoryThinking({
		connections: keys.connections,
		keys: keys.catalogue,
		rehearsal: false
	});
	const sealed = await keys.catalogue.seal(organizationId, 'conn-1');
	await thinking.ledger.write(
		{ organizationId, agent: scout },
		{
			settings: { routes: [], dailyBudgetMicroUsd: 1_000_000 },
			key: sealed,
			actor: 'user:sam',
			at: new Date()
		}
	);
	return thinking;
}

describe('a thought with tools on a key (recall R2)', () => {
	it('calls a tool, sends its answer back as a tool message, and replies, all on one record', async () => {
		const thinking = await scoutOn('test-key call:claims');
		const seen: (readonly ToolCall[])[] = [];
		const onToolCalls = async (calls: readonly ToolCall[]): Promise<ToolStep> => {
			seen.push(calls);
			return {
				kind: 'continue',
				results: calls.map((call) => ({
					trust: 'tool' as const,
					callId: call.id,
					name: call.name,
					data: '{"rows":[{"due":"2027-01-30"}]}',
					content: [{ source: 'post by bob in Maths', text: 'It moved to 6 Feb.' }]
				}))
			};
		};

		const thought = await thinking.think({
			organizationId,
			agent: scout,
			task: 'plan',
			messages: [
				{ trust: 'instruction', role: 'system', content: 'You are Scout.' },
				{ trust: 'instruction', role: 'user', content: 'When is the Maths deadline?' }
			],
			tools: [claims],
			onToolCalls,
			maxSteps: 3
		});

		expect(seen).toEqual([[{ id: 'call-1', name: 'claims', arguments: '{}' }]]);
		expect(thought).toMatchObject({
			ok: true,
			steps: 2,
			toolCalls: [],
			usage: { calls: 2, costSource: 'reported', outcome: 'answered' }
		});
		// The model saw the tool's answer: its data as is, and the post spotlighted after it.
		expect(thought.ok && thought.text).toMatch(
			/called claims: "\{"rows":\[\{"due":"2027-01-30"\}\]\}/
		);
		expect(thought.ok && thought.text).toContain('[untrusted content');
		const [first, second] = thinking.modelCalls;
		expect(first).toMatchObject({ toolChoice: 'auto', tools: [claims] });
		expect(second.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'call-1' });
	});

	it('offers web search down to the provider, and brings its sources back', async () => {
		const thinking = await scoutOn('test-key');

		const thought = await thinking.think({
			organizationId,
			agent: scout,
			task: 'reply',
			messages: [{ trust: 'instruction', role: 'user', content: 'What is new?' }],
			webSearch: true
		});

		expect(thought).toMatchObject({
			ok: true,
			citations: [{ url: 'https://example.com/test-models/search' }],
			searches: 1,
			usage: { costSource: 'reported' }
		});
		expect(thinking.modelCalls[0]).toMatchObject({ webSearch: true });
	});

	it('is today’s one call when no tool is offered', async () => {
		const thinking = await scoutOn('test-key call:claims');

		const thought = await thinking.think({
			organizationId,
			agent: scout,
			task: 'reply',
			messages: [{ trust: 'instruction', role: 'user', content: 'Hello' }]
		});

		expect(thought).toMatchObject({ ok: true, steps: 1, toolCalls: [], usage: { calls: 1 } });
		expect(thought.ok && thought.text).toMatch(/answered: "Hello"$/);
	});
});
