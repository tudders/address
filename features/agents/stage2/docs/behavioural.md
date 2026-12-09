# Agents — stage 2 behaviour

## Vocabulary

| Term            | Meaning                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------- |
| **Message**     | An item in the conversation between an owner and their agent, stored once in the agent's home. |
| **Reply**       | The agent's message answering one of the owner's. Its `causeId` is that message.               |
| **Turn**        | One message handed on to be answered.                                                          |
| **Status**      | Where an owner's message is: `delivered → thinking → answered \| refused \| failed`.           |
| **clientId**    | The sender's own id for a message. A second send with it is recognised as a retry.             |
| **Change feed** | The conversation in order of last change. A reader catches up with `after=<cursor>`.           |

## Definitions of done

1. As an owner, I want to send my agent a message and have it stored at once, so that delivery
   never waits for thinking.
2. As an owner, I want a retried send to be the same message, so that a flaky connection never
   says something twice.
3. As an owner, I want to see my agent's reply, and see that my message was answered, by catching up
   from where I left off.
4. As an owner, I want the trail to show the reply was caused by my message, so that "how did this
   happen?" has an answer.

## Acceptance examples

- **Send:** Given `scout`, when the owner sends "Find me an allotment forum", then the response is
  202 with the message `delivered`, authored `user:<id>`, and a `post` receipt for
  `agent:scout/message/<id>` at depth 0.
- **Reply:** Given that message, shortly afterwards the feed holds a reply "received", authored
  `agent:scout`, with `causeId` the owner's message. The owner's message is `answered`.
- **Catch-up:** Given the owner holds the cursor of their sent message, when they ask for
  `after=<that cursor>`, then they get their own message again, now `answered`, followed by the
  reply. After the reply's cursor there is nothing.
- **Retry:** Given a message sent with clientId `c-1`, when it is sent again with `c-1` and the same
  body, then the same message and receipt come back and nothing new is stored.
- **Conflict:** Given clientId `c-1` was used, when a different body is sent with `c-1`, then it is
  refused with 409 `client_id_conflict` and nothing is stored.
- **Empty / too long:** Given a blank body or one over 4,000 characters, then it is refused with
  400 `invalid_message` and nothing is stored.
- **Smuggled fields:** Given a body with `organizationId`, `actor`, `userId`, or any unknown field,
  then it is refused with 400 `invalid_request`.
- **Isolation:** Given `scout` belongs to organisation A, a member of organisation B gets 404
  `not_found` for both reading and sending, the same as for an agent that doesn't exist.
- **Trail:** Given an answered message, the trail's newest receipt is the agent's `post`, with
  `causeId` and `rootCauseId` the owner's `post` receipt, at depth 1.
- **Console:** Given the agent's home in the console, when the owner types and presses **Send**, then
  their message appears, then "received", and their message reads `answered`. The document is never
  reloaded.
