<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Mail, ShieldCheck, UserMinus, Users } from '@lucide/svelte';
	import { describeRole, organisationRoles } from '../domain/role';
	import type { OrganisationInvitation, OrganisationMember } from '../ports/membership-directory';

	// No message or problem prop: this component is one of several on the organisation settings page,
	// and a banner owned by the middle of the page reports a failure below the form that caused it.
	// The page owns the banner and shows it once, at the top.
	let {
		members,
		invitations,
		currentUserId
	}: {
		members: readonly OrganisationMember[];
		invitations: readonly OrganisationInvitation[];
		currentUserId: string;
	} = $props();

	const adminCount = $derived(members.filter((member) => member.role === 'admin').length);

	function formatDate(value: string | null): string {
		if (!value) return '—';
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
	}
</script>

<div class="space-y-6">
	<Card>
		<CardHeader>
			<div class="flex items-start gap-3">
				<div class="rounded-lg bg-primary/10 p-2 text-primary">
					<Mail class="size-5" aria-hidden="true" />
				</div>
				<div>
					<CardTitle>Invite someone</CardTitle>
					<CardDescription>
						They receive a link that joins them to this organisation. Until they accept, the
						invitation stays pending and can be cancelled.
					</CardDescription>
				</div>
			</div>
		</CardHeader>
		<CardContent>
			<SubmitForm action="?/invite" class="flex flex-wrap items-end gap-3">
				<div class="min-w-56 flex-1 space-y-2">
					<Label for="invite-email">Email</Label>
					<Input
						id="invite-email"
						name="email"
						type="email"
						required
						placeholder="person@example.com"
					/>
				</div>
				<div class="w-40 space-y-2">
					<Label for="invite-role">Role</Label>
					<select
						id="invite-role"
						name="role"
						class="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
					>
						{#each organisationRoles as role (role)}
							<option value={role}>{role}</option>
						{/each}
					</select>
				</div>
				<SubmitButton>Send invitation</SubmitButton>
			</SubmitForm>
		</CardContent>
	</Card>

	<Card>
		<CardHeader>
			<div class="flex items-start gap-3">
				<div class="rounded-lg bg-primary/10 p-2 text-primary">
					<Users class="size-5" aria-hidden="true" />
				</div>
				<div>
					<CardTitle>People</CardTitle>
					<CardDescription>
						{members.length} member{members.length === 1 ? '' : 's'} · {adminCount} admin{adminCount ===
						1
							? ''
							: 's'}. An organisation always keeps at least one admin.
					</CardDescription>
				</div>
			</div>
		</CardHeader>
		<CardContent>
			<div class="overflow-x-auto">
				<table class="w-full text-sm">
					<thead>
						<tr class="border-b text-left text-xs tracking-wide text-muted-foreground uppercase">
							<th scope="col" class="py-2 pr-4 font-medium">Person</th>
							<th scope="col" class="py-2 pr-4 font-medium">Role</th>
							<th scope="col" class="py-2 pr-4 font-medium">Joined</th>
							<th scope="col" class="py-2 text-right font-medium">Actions</th>
						</tr>
					</thead>
					<tbody class="divide-y">
						{#each members as member (member.id)}
							<tr>
								<th scope="row" class="py-3 pr-4 text-left font-normal">
									<span class="block font-medium">{member.name}</span>
									<span class="block text-xs text-muted-foreground">{member.email}</span>
									{#if member.userId === currentUserId}
										<span class="text-xs text-muted-foreground">(you)</span>
									{/if}
								</th>
								<td class="py-3 pr-4">
									<SubmitForm action="?/changeRole" class="flex items-center gap-2">
										<input type="hidden" name="memberId" value={member.id} />
										<select
											name="role"
											class="h-8 rounded-md border border-input bg-transparent px-2 text-sm"
											aria-label="Role for {member.name}"
										>
											{#each organisationRoles as role (role)}
												<option value={role} selected={role === member.role}>{role}</option>
											{/each}
										</select>
										<SubmitButton variant="outline" size="sm">Save</SubmitButton>
									</SubmitForm>
									<span class="mt-1 block text-xs text-muted-foreground">
										{describeRole(member.role)}
									</span>
								</td>
								<td class="py-3 pr-4 tabular-nums text-muted-foreground">
									{formatDate(member.joinedAt)}
								</td>
								<td class="py-3 text-right">
									<SubmitForm action="?/removeMember">
										<input type="hidden" name="memberId" value={member.id} />
										<SubmitButton variant="ghost" size="sm">
											<UserMinus class="size-4" aria-hidden="true" />
											Remove
										</SubmitButton>
									</SubmitForm>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</CardContent>
	</Card>

	<Card>
		<CardHeader>
			<div class="flex items-start gap-3">
				<div class="rounded-lg bg-primary/10 p-2 text-primary">
					<ShieldCheck class="size-5" aria-hidden="true" />
				</div>
				<div>
					<CardTitle>Pending invitations</CardTitle>
					<CardDescription>Invitations that have been sent but not yet accepted.</CardDescription>
				</div>
			</div>
		</CardHeader>
		<CardContent>
			{#if invitations.length === 0}
				<p class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
					No pending invitations.
				</p>
			{:else}
				<div class="overflow-x-auto">
					<table class="w-full text-sm">
						<thead>
							<tr class="border-b text-left text-xs tracking-wide text-muted-foreground uppercase">
								<th scope="col" class="py-2 pr-4 font-medium">Email</th>
								<th scope="col" class="py-2 pr-4 font-medium">Role</th>
								<th scope="col" class="py-2 pr-4 font-medium">Expires</th>
								<th scope="col" class="py-2 text-right font-medium">Actions</th>
							</tr>
						</thead>
						<tbody class="divide-y">
							{#each invitations as invitation (invitation.id)}
								<tr>
									<th scope="row" class="py-3 pr-4 text-left font-normal">{invitation.email}</th>
									<td class="py-3 pr-4">{invitation.role}</td>
									<td class="py-3 pr-4 tabular-nums text-muted-foreground">
										{formatDate(invitation.expiresAt)}
									</td>
									<td class="py-3 text-right">
										<SubmitForm action="?/cancelInvitation">
											<input type="hidden" name="invitationId" value={invitation.id} />
											<SubmitButton variant="ghost" size="sm">Cancel</SubmitButton>
										</SubmitForm>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</CardContent>
	</Card>
</div>
