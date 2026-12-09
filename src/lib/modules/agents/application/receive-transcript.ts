import { AgentNotFoundError, InvalidArrivalError } from '../domain/errors';
import { callLocale, inboxRules, mentionsIn, phoneKey, trustOf } from '../domain/item';
import type { Arrived } from '../ports/agent-homes';
import type { TranscriptSegment } from '../ports/voice';
import { contentHashOf } from './content-hash';
import type { AgentsDependencies } from './dependencies';

/**
 * A stretch of a call arrives in the agent's inbox as a `voice` item: the call is the locale, the
 * caller's number the author, and `<callId>:<segment>` the redelivery key, so a provider retrying a
 * segment stores it once. Trust follows the provider's verdict on the caller.
 *
 * No provider calls this yet (stage 3 defines the channel only). Whichever is chosen gets an
 * adapter that turns its webhook into `TranscriptSegment`s and calls this.
 */
export async function receiveTranscript(
	deps: AgentsDependencies,
	segment: TranscriptSegment
): Promise<Arrived> {
	const text = segment.text.trim();
	if (!text) throw new InvalidArrivalError('A transcript segment needs some words.');
	const listing = await deps.directory.findByHandle(segment.handle);
	if (!listing) throw new AgentNotFoundError();

	return deps.homes.arrive(listing.agentId, {
		at: segment.spokenAt,
		draft: {
			channel: 'voice',
			locale: callLocale(segment.callId),
			author: phoneKey(segment.from),
			trust: trustOf({ kind: 'voice', callerVerified: segment.callerVerified }),
			subject: null,
			body: text.slice(0, inboxRules.bodyMax),
			contentHash: await contentHashOf(`${segment.callId}\n${segment.segment}\n${text}`),
			externalId: `${segment.callId}:${segment.segment}`,
			attachments: segment.recordingKey
				? [{ key: segment.recordingKey, name: null, type: 'audio/*', size: 0 }]
				: [],
			meta: { callId: segment.callId, segment: segment.segment, to: segment.to ?? null },
			edges: mentionsIn(text).map((to) => ({ kind: 'mentions', to }))
		}
	});
}
