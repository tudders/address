// The thinking settings tab: every agent's thinking at a glance. Each agent owns its models and its
// budget (changed on `/app/agents/<id>/thinking`); this is the owner's overview, read in one go
// from the organisation's rollup, beside the directory's list of agents.

import { thinkingFor } from '$lib/composition/thinking';
import { createAgents } from '$lib/modules/agents/server';
import { defaultDailyBudget } from '$lib/modules/thinking/client';
import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	// A removed member's session has no organisation (agents stage 8). The layout gives it one, so
	// only that session waits for it; a session that carries its organisation never waits.
	const organizationId = locals.session?.activeOrganizationId ?? (await parent()).organizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');

	const both = Promise.all([
		createAgents(platform.env).list(organizationId),
		thinkingFor(platform.env).viewOverview(organizationId, 7)
	]);
	// The newest page of agents. One that has never thought or been set up has not reported to the
	// rollup yet: it has the default budget and has spent nothing.
	const agents = both.then(([page, view]) => {
		const reported = new Map(view.agents.map((agent) => [agent.agentId, agent]));
		return page.items.map((listing) => {
			const seen = reported.get(listing.agentId);
			return {
				agentId: listing.agentId,
				name: listing.name,
				reported: seen !== undefined,
				dailyBudgetMicroUsd: seen?.dailyBudgetMicroUsd ?? defaultDailyBudget,
				todayMicroUsd: seen?.todayMicroUsd ?? 0,
				windowMicroUsd: seen?.windowMicroUsd ?? 0,
				calls: seen?.calls ?? 0
			};
		});
	});
	// The owner's whole daily exposure counts the listed agents that have not reported yet, at the
	// default budget, as well as every agent that has.
	const overview = Promise.all([both, agents]).then(([[, view], rows]) => {
		const unreported = rows.filter((row) => !row.reported).length;
		const daily = view.budget.dailyMicroUsd + unreported * defaultDailyBudget;
		return {
			report: view.report,
			budget: {
				dailyMicroUsd: daily,
				spentTodayMicroUsd: view.budget.spentTodayMicroUsd,
				remainingTodayMicroUsd: Math.max(0, daily - view.budget.spentTodayMicroUsd)
			}
		};
	});

	// Both sections stream behind their own skeletons (ADR 0003).
	return { agents, overview };
};
