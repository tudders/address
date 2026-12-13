/**
 * Who asked for an action, in words for the people who see its approval (agents stage 8). An
 * action's initiator is a canonical key: `user:<id>` for a member in chat, `person:<email>` for mail,
 * or `hook:<hookId>` for a webhook (stage 7). The loaded list and a card pushed live both use this,
 * so they always agree.
 *
 * `hooks` is the page's own hooks slice, which every member has. A hook that is not on that page
 * (the list is paged, newest first) is "a webhook". Reads nothing.
 */
export function initiatorLabel(
	initiator: string,
	hooks: readonly { readonly id: string; readonly givenTo: string }[]
): string {
	if (initiator.startsWith('person:')) return initiator.slice('person:'.length);
	if (initiator.startsWith('hook:')) {
		const hookId = initiator.slice('hook:'.length);
		return hooks.find((hook) => hook.id === hookId)?.givenTo ?? 'a webhook';
	}
	// A member, shown by key as before.
	return initiator;
}
