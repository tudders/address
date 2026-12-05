// Request validation as a shared primitive. Cabidela is Cloudflare's JSON Schema validator and,
// unlike ajv's compiled mode, never uses eval -- which Workers forbid. It stays quarantined here so
// no route or module imports the vendor directly: they see a schema in, a result out.
//
// Cabidela reports failure by throwing; this wrapper converts that into a result object so callers
// can turn a message into a `fail(400, ...)` without try/catch at every call site. Set an
// `errorMessage` on a schema level to control the message reported when that level fails.

import { Cabidela } from '@cloudflare/cabidela';

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; message: string };

export interface Validator<T> {
	parse(payload: unknown): ValidationResult<T>;
}

export function createValidator<T>(schema: Record<string, unknown>): Validator<T> {
	const cabidela = new Cabidela(schema, { errorMessages: true });

	return {
		parse(payload: unknown): ValidationResult<T> {
			try {
				cabidela.validate(payload);
			} catch (cause) {
				return {
					ok: false,
					message: cause instanceof Error ? cause.message : 'Invalid input.'
				};
			}
			return { ok: true, value: payload as T };
		}
	};
}

/** Flattens a form into the plain object a JSON schema describes. File fields are dropped. */
export function formDataToObject(form: FormData): Record<string, string> {
	const record: Record<string, string> = {};
	for (const [key, value] of form) {
		if (typeof value === 'string') record[key] = value;
	}
	return record;
}
