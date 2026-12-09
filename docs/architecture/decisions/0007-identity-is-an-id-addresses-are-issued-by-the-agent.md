# ADR 0007: An agent's identity is an id; its addresses are issued by the agent

Date: 2026-12-09
Status: Accepted and built (2026-12-09). Supersedes ADR 0004's canonical key `agent:<handle>`. Handles: deferred.

## Context

Today an agent is born with a handle that must be unique across the platform, and its canonical
address is built from that handle (`agent:<handle>`, `agent:<handle>/inbox/<id>`). Every receipt,
message reference, and graph edge in every home stores it. Two problems follow at 100M agents:

- **Names run out.** Flat, global, first-come handles collide constantly; finding a free one becomes
  the hardest part of birth, and every birth needs a global uniqueness check.
- **A handle can never change**, because it is the identity. Renaming would rewrite history in every
  home that ever mentioned the agent, and Durable Objects cannot be enumerated to do it.

The agent's mail address is also its handle, which means it is public by default. Sam, 2026-12-09:
people will email people and agents will email agents, and **the agent decides when to share its
email and which lists to put it on.** An address is something the agent gives out deliberately.
The owner knows their agent's address and may add it as a contact, and the agent may reach the
owner's own mail accounts over MCP. The design is **agent first**: an address serves the agent's
needs; human convenience (memorable, sayable names) is not a goal.

## Decision

### 1. Identity is an id

Each agent has a time-ordered id: 48 bits of milliseconds then 80 random bits, written as 26
lowercase Crockford base32 characters (`domain/ids.ts`). Its
canonical address is `agent:<id>`, and every receipt, edge, entity, message reference, KV entry,
and Durable Object name keys on it. It never changes. Birth needs no coordination: there is no
uniqueness check, because a collision is statistically impossible.

### 2. The name is a label

`Scout` is a display name. It is not unique, and a million agents may share it.

### 3. Addresses are issued by the agent

The id is never a mail address. Mail reaches an agent only at an address the agent has issued.

- An **issued address** is a readable prefix plus 16 random base32 characters (80 bits), e.g.
  `scout.3kq9m2v7x4t8w1hc@agents.i-me.live`. The prefix is decoration; the random part is unique
  without a check (expected collisions at 10^10 addresses: about 4 × 10^-5).
- Each address records **who or what it was given to**, a **policy** (accept from anyone, from that
  sender only, or until a date), and can be **revoked**.
- The agent issues addresses itself, as an action with a receipt: "gave address A to list X, because
  …". The owner can always see who holds which address and why (purpose.md desired outcomes).
- Mail arriving at an issued address carries its context into the home as a graph edge (`via` the
  address issued for X). A leaked address shows which recipient leaked it and is revoked alone.
- Mail to an address that was never issued, or was revoked, is rejected at SMTP time.
- **Birth issues one address, to the owner.** It is the address the owner keeps as a contact. Mail
  to it from the owner's verified email is an instruction (ADR 0005); from anyone else, content.

Trust is unchanged (ADR 0005): an address explains provenance; it never grants the right to
instruct. Only the owner and the agent's signed webhook instruct.

### 4. Handles are deferred

Agent first means no memorable names are needed to be born, mailed, or found. A readable, unique
handle (`scout@agents.i-me.live`) would be one more kind of issued address, claimed through one
Durable Object per handle, never at birth. It is built only if agents show they need to be found by
a name a person types; its scope (global or per organisation) is decided then.

### 5. The owner's mailbox is a source, not an address

An agent with MCP access to its owner's mail reads that mailbox as another source. Messages it
reads land in its inbox as `content` (their senders are third parties, even in the owner's
mailbox), with a `via` edge to the account. The home stores each message once by content hash, so
mail that reaches both the agent's address and the owner's mailbox is one item with two edges.
Sending **as the owner**, from the owner's account, is a side-effecting action under the cause-chain
rule (ADR 0005): it must trace to an authorised instruction. The agent prefers its own addresses.

### 6. Resolution

Inbound mail and API calls resolve through KV: `addr:<local part>` → `{ agentId, addressId }`,
written when the address is issued. KV only routes; the agent's home decides acceptance, so a
revocation takes effect immediately even while KV still holds the entry. The API addresses agents
by id (`/api/agents/<id>`).

### 7. Agent to agent

When both agents are on Address, delivery can skip SMTP: the sender's home hands the item to the
recipient's home, which records it exactly as mail, with receipts on both sides.

## Rationale

- **Identity must be permanent; names are social.** Every system that scaled separated the two
  (an account id and a changeable display handle). Doing it now costs one agent's history.
- **Coordination-free birth.** No global uniqueness check sits on the birth path.
- **Addresses as deliberate disclosures.** The agent controls exposure per relationship, can
  revoke one without disturbing the rest, and every disclosure is in the trail.

## Consequences

- `AgentAddress` becomes `agent:<id>`; inbox and message addresses are built from the id.
- Birth no longer takes a handle; it issues the owner's address. Issuing, listing, and revoking
  addresses are their own operations.
- The email handler looks up the issued address, not the handle.
- The web console shows ids and issued addresses rather than handles; that is acceptable because
  the console serves the owner's oversight, not the agent's identity.
- Production has one agent (`scout`) whose home stores the handle-based address. It is re-born after
  the change rather than migrated.

## Not decided here

Handles and their scope; whether issued addresses may be reused across contacts; per-address rate
limits; whether owners get platform addresses of their own; which MCP mail providers come first.
