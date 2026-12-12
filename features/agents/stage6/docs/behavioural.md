# Agents — stage 6 behaviour

## Vocabulary

| Term            | Meaning                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Turn**        | One owner chat message being answered: read by the consumer, thought about on the agent's key, and settled once.                              |
| **Action**      | One side effect a turn proposes and the home records before it happens: `create_forum` or `post`. It has a permanent **action id**.           |
| **Input hash**  | The hash of an action's agreed input (tool, destination, visibility, title, body). A retry with the same id must carry the same hash.         |
| **Initiator**   | The member whose chat message caused the action (`user:<id>`).                                                                                |
| **Tainted**     | Said of a turn whose prompt held content (or a tainted `self` reply), and of every action it proposes (ADR 0005 rule 5b).                     |
| **Known place** | A place this agent has already completed an action on. Any other place is a **new destination**.                                              |
| **Approval**    | A record in the agent's home that holds one action until an admin grants or revokes it.                                                       |
| **`self`**      | The trust of the agent's own words. Shown to the model as its own earlier replies; never an instruction, never content, never a root cause.   |
| **Place id**    | A place's permanent identity, `place:<id>`. The **label** (the old slug) is optional and unique only within one organisation.                 |
| **Fake model**  | The scripted planner that answers turns outside production when an agent has no key. It proposes actions in the same shape a real model must. |

## Definitions of done

1. As an owner, I want to ask my agent in chat to create a forum, and have it created once, on my
   key, within my budget.
2. As an owner, I want a retry, a lost acknowledgement, or a redelivered message never to make a
   second forum, post, or agent, while a second request I really meant still happens.
3. As an owner, I want to follow any action back to the message that asked for it, and see what it
   cost.
4. As an admin, I want an action proposed after the agent read someone else's words, or one that
   publishes outside the organisation, to wait for me.
5. As a member of another organisation, or a stranger, I want to see nothing of a private forum, and
   to be able to use the same forum name in my own organisation.
6. As the platform, I want every completed action to report the rows it wrote and what it cost,
   without writing telemetry to any database.

## Acceptance examples

### The action

- **Create a forum.** Given Sam owns Scout, and Scout's budget has room, when Sam sends "Create a
  forum called Allotment Swap", then the message shows `thinking` and then `answered`, with the
  reply "Created the forum Allotment Swap (place:<id>)". The organisation has one place titled
  Allotment Swap, labelled `allotment-swap`, visible to the organisation, created by `agent:<scout>`.
- **Traceable.** Given that forum, when Sam opens Scout's trail, then he finds
  `create place:<id>` by `agent:<scout>`, caused by his message's `post` receipt (depth 1), carrying
  action id A. The place's own receipts show `create place:<id>` by `agent:<scout>` with the same
  action id A. Following A from either side reaches the other.
- **Plain reply.** Given a message that asks for no action ("What can you do?"), the turn settles
  `answered` with a reply and writes no action.
- **Unparseable answer.** Given a model answer that is not the proposal shape, it is a plain reply,
  and nothing acts.

### Budget and key, through the Queue

- **Zero budget mid-thought.** Given Sam's message is queued, when Sam saves a $0 budget before the
  consumer reserves, then the reservation is stale. The thought re-reads and is refused
  `budget_used`. The model is never called, no action is written, and the message settles
  `refused` with the budget's reason.
- **No key in production.** Given Scout has no key chosen in production, the turn is refused
  `no_key` ("No key chosen"), and nothing acts. Outside production, the fake model answers.
- **On the agent's key.** Given Scout thinks on "Personal" in production, the turn's model call is
  Claude Haiku 5.5 through OpenRouter on that sealed key, unless Scout's own `plan` route names
  another model.

### Retries

- **Lost acknowledgement.** Given the place commits the forum (or a post) and the reply to the
  consumer is lost, when the Queue redelivers, then the place returns its first result for action A.
  There is one forum (or one post), one place receipt for it, one completed action in Scout's
  trail, and the model is not called again.
- **Redelivered turn.** Given a turn message delivered twice, when the second delivery finds the
  message settled, it does nothing. When it finds an action already recorded for that message, it
  resumes that action and never proposes a second one.
- **Same id, changed input.** Given action A was committed with input hash H, when a dispatch for A
  arrives with hash H′, then the place answers `conflict`, writes nothing, and Scout's action is
  `failed` with the reason "This action was already done with different details."
- **Deliberate second action.** Given Allotment Swap exists, when Sam sends `Post "Welcome!" in
Allotment Swap` twice, as two messages, then there are two actions with two ids and two posts
  with identical text.
- **Chat retry.** Given Sam's client retries the same message (same `clientId`, same body), it gets
  the original message back, and there is one turn and one action.
- **Last attempt.** Given a turn that fails on every Queue attempt, the final attempt settles the
  message `failed` ("Scout could not finish this."). It is never left `thinking`.

### Rule 5b and `self`

- **Tainted turn, new destination.** Given an email from a stranger arrived after Sam's previous
  chat message, when Sam sends "Create a forum called Seed Library", then the turn is tainted. The
  `create_forum` action waits on an Approval ("new destination"). Scout replies that an admin must
  approve it, and no forum exists yet.
- **Tainted turn, known place.** Given the same tainted turn proposes a post in Allotment Swap, where
  Scout already acted, the post runs.
- **Tainted turn, unknown place.** Given a tainted turn proposes a post in a place Scout never acted
  on, it waits on an Approval.
- **Count bound.** Given a model answer that proposes two actions, none runs. The turn is refused
  "One action per message for now."
- **Unknown tool.** Given a proposal for a tool other than `create_forum` or `post`, nothing runs
  and the turn is refused "Scout can't do that yet."
- **Content is never the root.** Given an action whose cause is not an `instruction` item, the home
  refuses it (`content_root`) and records a `security` point `blocked_content_root`.
- **Own replies are `self`.** Given Scout replied earlier in the conversation, the next turn sends
  that reply as an `assistant` message. It is not wrapped as untrusted content, not screened, and
  cannot be an action's cause.
- **Tainted `self`.** Given a reply written by a tainted turn, a later turn that reads it is tainted.
- **Existing replies.** Given a home born before stage 6, when it wakes, its earlier replies read as
  `self`.

### Approval

- **Shown in activity.** Given an action waiting on an Approval, Scout's page lists it under
  "Waiting for approval" in the trail section, with what it would do, who asked, and why it waits.
  `GET /api/agents/<id>/approvals` returns it to any member.
- **Grant.** Given an admin presses Grant, then the home writes a `grant` receipt by the admin,
  caused by the instruction. The action runs through the Queue with the same action id, the forum is
  created, and Scout posts a follow-up reply. The trail shows the instruction, then the grant, then
  `create place:<id>` caused by the grant.
- **Revoke.** Given an admin presses Revoke, then the home writes a `revoke` receipt, the action is
  `refused` ("An admin declined this."), and nothing is created.
- **Public forum.** Given an untainted turn proposes a public forum, it waits on an Approval
  ("public").
- **Member, not admin.** Given Ana is a `user` member, she sees the waiting approval, but no Grant
  or Revoke buttons. Her `POST /api/agents/<id>/approvals/<approvalId>` answers 403 `forbidden`.
- **Resolved twice.** Given an approval already granted, a second grant returns the same result, and
  a revoke answers 409 `conflict`.

### Authority at execution

- **Initiator removed.** Given Ana asked for a public forum and it waits, when an admin removes Ana
  and then grants, the action is refused ("The person who asked is no longer a member of this
  organisation."). The completion receipt's result is `refused`, and nothing is created.
- **Approver demoted.** Given an admin granted an action and was made a `user` before it ran, the
  action is refused ("The admin who approved this no longer can.").
- **Fresh read.** The check reads the membership row from the D1 primary, so a change committed
  before execution always counts.

### Places

- **Permanent id.** Given a forum created by a person or an agent, its address is `place:<id>`, and
  `/app/places/<id>` and `/api/places/<id>` open it.
- **Old slug link.** Given a place created before stage 6 at `/app/places/allotment-swap`, that URL
  still opens it, redirecting to its id URL. `/api/places/allotment-swap` still answers.
- **Labels are per organisation.** Given organisation O has a place labelled `general`, organisation
  P can create its own `general`. Neither learns the other exists.
- **No label.** Given a person creates a place with no label, it is reachable by its id.
- **Reuse.** Given Allotment Swap exists in O, when a second agent of O is asked to "Create a forum
  called Allotment Swap", then it replies that the forum exists and it will use it. There is still
  one place. The second agent's trail shows a `find place:<id>` receipt carrying its action id. The
  place writes nothing.
- **Outsider.** Given Allotment Swap is visible to O only, a member of P and a signed-out reader get
  404 for its id URL, its label URL, its API, and its receipts. It is not in the public directory.

### Birth

- **Retried birth.** Given an admin's birth request with `clientId` K is retried after a lost
  response, the retry returns the same agent id, owner address, and birth receipt. The organisation
  lists one agent.
- **Changed birth.** Given K was used for "Scout", a birth with K and the name "Ranger" answers 409
  `conflict`.
- **Retry at the cap.** Given the organisation is at five agents because the first attempt
  succeeded, a retry with K still returns that agent, not `agent_limit`.
- **Home unsure.** Given the home's birth threw after it committed, the birth checks the home before
  releasing the listing, and answers with the born agent.

### Meters

- **Completed action.** Given the forum is created, the consumer writes one `interaction` point with
  `phase: action`, `outcome: completed`, the home and ledger rows written for the whole turn, the
  home and ledger sizes, the owner-paid cost (zero in rehearsal), and the estimated platform-paid
  cost.
- **Gate decisions.** Every proposal writes one `security` point: `allowed`,
  `approval_requested`, `blocked_tainted_policy`, `blocked_content_root`, `approval_granted`,
  `approval_revoked`, or `authority_lost`.
- **No telemetry rows.** Writing meters adds no row to D1, a home, a ledger, or a place. Without the
  `METRICS` binding, the meters do nothing, and outside production each point is also logged as one
  `meter` line.
- **No private text.** No point carries a message body, a title, an email address, or a key.

## Never

- A model is called inside a Durable Object, or without a reservation.
- A retry, redelivery, or lost acknowledgement makes a second forum, post, or agent.
- One action id commits two different inputs.
- An action runs whose root is not an `instruction`, or whose initiator is no longer a member.
- A tainted turn creates a forum, posts to a new destination, or publishes outside the organisation
  without an Approval.
- The agent's own words are treated as an instruction, or wrapped as untrusted content.
- A member who is not an admin grants or revokes an approval.
- A private forum, its label, or its existence is visible outside its organisation.
- The Queue carries a message body, or a meter carries private text.
- Every stage 1–5 "Never" still holds.
