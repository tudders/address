# Agents — stage 3 behaviour

## Vocabulary

| Term            | Meaning                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Item**        | Anything that arrived in an agent's home, on any channel. Stored once. A chat message is an item.                     |
| **Channel**     | How it arrived: `chat`, `email`, `webhook`, `voice`. Open: a new channel is a new word.                               |
| **Locale**      | The thread or conversation an item belongs to: `chat:owner`, `email:<root id>`, `hook:<source>`, `call:<id>`.         |
| **Trust**       | `instruction` (the agent may act on it) or `content` (it may only be read). Decided once, on arrival.                 |
| **Entity**      | One canonical node per person, agent, place, hook, or locale: `person:<email>`, `agent:<handle>`, …                   |
| **Edge**        | An exact, structural link read from the arrival: `from`, `in-locale`, `caused-by`, `reply-to`, `sent-to`, `mentions`. |
| **Hook secret** | The agent's own webhook signing secret. Only its owner and its home hold it.                                          |

## Definitions of done

1. As an owner, I want everything that reaches my agent — chat, email, webhooks, calls — in one inbox,
   so that I search one place.
2. As an owner, I want to find everything from one person, the thread an item came from, and what an
   item caused, so that "how did this happen?" has an answer.
3. As an owner, I want only me (my session, my verified address on authenticated mail, my agent's
   webhook secret) to give my agent instructions, so that a stranger's words are never orders.
4. As an outside system, I want to send an agent a signed webhook and have a redelivery count once.
5. As an owner, I want chat to keep working exactly as before.

## Acceptance examples

- **One store:** Given `scout` received a chat message, a webhook, and an email, the inbox lists all
  three newest first, each with its channel, author, trust, and a preview.
- **Search:** Given those items, searching "allotments forum" finds every item whose subject or body
  says "allotment" and "forum" (stemmed; the last word also as a prefix), with the hits marked.
- **From X:** Filtering by `author=person:carol@example.org` lists only Carol's items.
- **Thread:** Given Carol replied to the owner's email, the owner's email lists Carol's reply under
  replies, and both share the locale `email:<root Message-ID>`.
- **Caused:** Given the owner's chat message was answered, its item view lists the reply and the
  agent's `post` receipt at depth 1.
- **Owner's mail:** Given mail from the owner's address whose receiving server says `dmarc=pass`
  for that domain, the item is an `instruction`. The same From without that verdict is `content`.
- **Stranger's mail:** Mail from anyone else is `content`, however authenticated.
- **Unknown recipient:** Mail to `nobody@<agent domain>`, or with agent email switched off, is
  rejected at SMTP time and nothing is stored.
- **Signed webhook:** Given the owner made a secret, a delivery signed with it is stored as an
  `instruction` by `hook:<source>`, with a `post` receipt. A redelivery of the same `id` returns the
  same item with `duplicate: true`. A wrong signature is 400 `invalid_signature`; before any secret
  exists, 400 `hook_not_configured`; nothing is stored either way.
- **Rotation:** Rotating the secret writes an `update` receipt on `agent:<handle>/hook`; the old
  secret stops working at once.
- **Chat unchanged:** Every stage 2 chat example still holds; a home with stage 2 messages keeps
  their ids, order, and cursors after it moves to items.
- **No thinking:** No arrival calls a model or queues work; the interpret seam reads past a
  watermark.
- **Isolation:** Another organisation's member gets 404 for the inbox, an item, and the hook secret.

## Never

- An item from anyone but the owner's session, the owner's authenticated address, or a valid
  signature is an `instruction`.
- The webhook secret appears in a page's HTML or in a receipt.
- The same delivery is stored twice.
- Deduplication crosses agents (R2 keys are per agent).
