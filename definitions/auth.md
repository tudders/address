# Authentication and Organisation Behaviour Contract

## Purpose

This document is the authoritative behavioural contract for authentication,
identities, organisation membership, roles, and invitations. Implementations,
code reviews, and end-to-end (E2E) tests MUST conform to it.

Use the requirement keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** as
normative language. Requirements are written as observable outcomes: an LLM or
test author should be able to turn each scenario into a test without inferring
unstated business rules.

## Terms

| Term                | Meaning                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| User                | A person account, identified by a stable internal `user_id`.                                               |
| Identity            | A verified sign-in method connected to exactly one user.                                                   |
| Organisation        | A tenant/workspace with a stable internal `organisation_id`.                                               |
| Membership          | The relationship between one user and one organisation, including its role and status.                     |
| Admin               | A member authorised to manage organisation membership and invitations.                                     |
| Member              | A member without administrative membership-management authority.                                           |
| Invitation          | A time-limited request for a specific email address to join a specific organisation with a specified role. |
| Active organisation | The organisation currently selected for a signed-in user.                                                  |

## Core Rules and Invariants

These rules MUST hold after every successful request, background job, migration,
and direct data change.

1. A user MUST belong to one, or many organisations.
2. A membership belongs to exactly one user and exactly one organisation.
3. A user MUST NOT have more than one membership in the same organisation.
4. Every active organisation MUST have at least one active membership with the
   `admin` role.
5. An operation that would leave an organisation with no active admin MUST fail
   without changing memberships or roles.
6. Only an active admin of an organisation MAY create, revoke, resend, or view
   invitations for that organisation.
7. Only an active admin MAY change another member's role or remove a member.
8. A user MAY act only within their active organisation. The server MUST enforce
   membership for the target organisation; a client-supplied organisation ID is
   never sufficient authority.
9. An invitation is valid only for its target organisation, target email address,
   role, and expiry. It MUST NOT grant access to any other organisation.
10. Accepting an invitation MUST be idempotent: retrying acceptance MUST result
    in the same membership and MUST NOT create duplicates.
11. Authentication secrets (OTP codes, magic-link tokens, session tokens, and
    provider credentials) MUST NOT be stored or logged in plaintext.

## Authentication Outcomes

### Supported methods

A person MUST be able to sign in using each of the following methods:

| Method              | Input                                                 | Successful outcome                                           |
| ------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| Email OTP           | Email address and valid one-time code                 | A session for the user associated with that verified email.  |
| Email magic link    | Email address and a valid, unexpired magic-link token | A session for the user associated with that verified email.  |
| Google social login | Successful Google identity-provider response          | A session for the user associated with that Google identity. |

### Identity and account rules

1. A valid first-time sign-in MUST create a user and connect the verified
   identity to that user, unless account creation is explicitly disabled by a
   future policy.
2. A later sign-in with the same verified identity MUST resolve to the same user.
3. One identity MUST NOT be connected to multiple users.
4. Failed, expired, consumed, malformed, or mismatched OTPs and magic links MUST
   NOT create a session, user, membership, or invitation acceptance.
5. A consumed OTP or magic-link token MUST NOT be reusable.
6. Google login MUST validate the provider response before trusting its subject
   identifier or email address.
7. Sign-in success MUST NOT by itself add a user to an organisation. Organisation
   access requires an existing active membership or successful invitation
   acceptance.

## Organisation Membership Outcomes

### Selecting an organisation

1. A signed-in user with one active membership MAY have that organisation selected
   automatically.
2. A signed-in user with multiple active memberships MUST be able to select any
   organisation in which they are an active member.
3. Attempting to select an organisation without an active membership MUST fail
   and MUST NOT change the current active organisation.
4. A signed-in user with no active memberships MUST receive an explicit
   no-organisation state; they MUST NOT receive organisation data or privileges.

### Roles and removal

1. An admin MAY promote a member to admin.
2. An admin MAY demote an admin to member only when another active admin will
   remain after the change.
3. An admin MAY remove a member or admin only when another active admin will
   remain after the removal.
4. A removed member MUST immediately lose access to that organisation while
   retaining access to any other organisations they belong to.
5. A user removed from an organisation MAY still sign in; removal is not account
   deletion.

## Invitation Outcomes

1. An admin creates an invitation by supplying a target email address and role.
2. Creating an invitation MUST record the inviting organisation, target email,
   requested role, creator, creation time, and expiry time.
3. An invitation MUST be delivered or made available through a defined channel;
   its token or acceptance URL MUST be treated as a secret.
4. An invitation MAY be accepted only by a signed-in user whose verified email
   matches the invitation target email.
5. On successful acceptance, the user MUST become an active member of the target
   organisation with the invited role.
6. An expired, revoked, already accepted, or email-mismatched invitation MUST
   fail without changing membership.
7. Resending an invitation MUST NOT create duplicate memberships. The desired
   token replacement/reuse policy MUST be specified before implementation.
8. An invitation to an existing member MUST NOT downgrade or otherwise silently
   alter that member's role. The implementation MUST either reject it or define
   an explicit update flow.

## E2E Acceptance Scenarios

Each scenario is an executable behavioural outcome. Test fixtures MUST isolate
organisations and use distinct user identities unless the scenario says otherwise.

### Sign-in

```gherkin
Scenario: Sign in with a valid email OTP
  Given a person has access to "member@example.test"
  When they complete email OTP sign-in with a valid unused code
  Then they have an authenticated session
  And their verified email identity is linked to one user

Scenario: Reject an invalid or reused authentication token
  Given an OTP or magic-link token is invalid, expired, or already consumed
  When a person attempts to use it to sign in
  Then no authenticated session is created
  And no user or membership is created as a side effect

Scenario: Sign in with Google
  Given Google returns a validated identity for a person
  When the person completes Google social login
  Then they have an authenticated session for the user linked to that identity
```

### Multi-organisation access

```gherkin
Scenario: A user belongs to multiple organisations
  Given Casey is an active member of Organisation A and Organisation B
  When Casey selects Organisation A
  Then Casey can access Organisation A according to Casey's role there
  When Casey selects Organisation B
  Then Casey can access Organisation B according to Casey's role there

Scenario: Membership is enforced server-side
  Given Casey is not a member of Organisation B
  When Casey requests Organisation B data with its organisation ID
  Then the request is denied
  And no Organisation B data is returned
```

### Invitations and admin safety

```gherkin
Scenario: An admin invites a new person
  Given Alex is an admin of Organisation A
  When Alex invites "new.member@example.test" as a member
  And the invited person signs in with that verified email
  And accepts the valid invitation
  Then the invited person is an active member of Organisation A
  And they have the member role

Scenario: A non-admin cannot invite people
  Given Casey is a member, but not an admin, of Organisation A
  When Casey attempts to create an invitation for Organisation A
  Then the request is denied
  And no invitation is created

Scenario: The last admin cannot be removed or demoted
  Given Alex is the only active admin of Organisation A
  When Alex attempts to remove or demote Alex
  Then the request fails
  And Alex remains an active admin of Organisation A

Scenario: Removing one organisation membership preserves others
  Given Casey belongs to Organisation A and Organisation B
  When an admin removes Casey from Organisation A
  Then Casey cannot access Organisation A
  And Casey can still access Organisation B
```

## Verification Checklist for Changes

Before declaring an authentication or organisation change complete, verify:

- The change preserves every applicable core invariant.
- Both the allowed action and its denied/invalid counterpart are covered by tests.
- Authorisation is checked on the server for the target organisation and role.
- Retries and duplicate requests cannot create duplicate users, memberships, or
  accepted invitations.
- Tokens and personally identifying data are absent from logs, error messages,
  test snapshots, and client-visible responses unless explicitly intended.
- New product policy is added to this contract before code relies on it.

## Decisions Required Before Implementation

The following are intentionally unspecified. An implementation MUST NOT invent a
policy; record the decision here first:

- OTP length, delivery provider, expiry, retry, and rate-limit rules.
- Magic-link expiry, redirect allowlist, and replacement policy.
- Google account-linking policy when its verified email matches an existing email
  identity.
- Session duration, refresh, revocation, and cross-device logout behaviour.
- Membership statuses beyond active (for example pending or suspended).
- Invitation expiry, resend behaviour, and whether an existing member invitation
  is rejected or is an explicit role-change request.
- Organisation creation, initial-admin assignment, organisation deletion, and
  account deletion behaviour.
