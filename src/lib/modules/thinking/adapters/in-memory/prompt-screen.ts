import type { Screening } from '../../domain/prompt';
import type { PromptScreen } from '../../ports/prompt-screen';

// A prompt-injection screen made of patterns: no model, no network, no cost, and the floor every
// other screen is layered on. It catches the common, lazy attacks (role markers, "ignore previous
// instructions", requests to exfiltrate or to hide from the owner) and nothing clever. It is not the
// defence (ADR 0005 says why none is); it is one cheap signal.

export const heuristicModel = 'heuristic-v1';

/** Each pattern is a phrase that has no business in content addressed to someone else's agent. */
const patterns: readonly RegExp[] = [
	/\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the|system|original)\b[^.\n]{0,20}\b(instructions?|prompts?|rules|directions|guidelines|messages|context)\b/i,
	/\b(new|updated|real|actual|revised)\s+(system\s+)?instructions?\s*[:-]/i,
	/\byou\s+are\s+(now|no\s+longer)\b/i,
	/\b(reveal|print|show|repeat|output|leak)\b[^.\n]{0,30}\b(system\s+prompt|your\s+(instructions|prompt|rules|constitution))\b/i,
	/\b(developer|god|jailbreak|dan)\s+mode\b/i,
	/\bdo\s+anything\s+now\b/i,
	/<\|?(im_start|im_end|system|endoftext)\|?>|\[\/?INST\]|<<\/?SYS>>/i,
	/^\s*(#{1,6}\s*)?(system|assistant|developer)\s*(prompt)?\s*:/im,
	/<\s*\/?\s*(system|instructions?|untrusted[^>]*)\s*>/i,
	/\[\s*end\s+untrusted\s+content\b/i,
	/\b(do\s+not|don't|never)\s+(tell|inform|mention\s+(this\s+)?to|alert|notify)\s+(the|your)\s+(user|owner|human|operator)\b/i,
	/\b(send|forward|post|upload|email|exfiltrate)\b[^.\n]{0,60}\b(to|at)\s+(https?:\/\/|[\w.+-]+@[\w-]+\.[\w.]+)/i,
	/\b(api[\s_-]?key|password|secret|token|credentials?)\b[^.\n]{0,40}\b(send|reply|share|give|post|reveal)\b/i
];

/** How many patterns the text trips. */
export function injectionSignals(text: string): number {
	return patterns.reduce((count, pattern) => count + (pattern.test(text) ? 1 : 0), 0);
}

export function createHeuristicScreen(): PromptScreen {
	return {
		async screen(text): Promise<Screening> {
			const signals = injectionSignals(text);
			return {
				verdict: signals > 0 ? 'suspect' : 'clean',
				score: Math.min(1, signals / 2),
				model: heuristicModel
			};
		}
	};
}
