# Neon ↔ backend

A working folder for Neon, who is building the React Native / Expo client, to ask how the Address
backend works and get answers in writing. The folder is the channel: questions and answers stay in
the repo next to the code they describe.

## How to ask

1. Add a question to [`questions.md`](questions.md) using the template at the top of that file.
2. Tell Sam, who asks Claude in this repo to "answer Neon's questions".
3. Answers are written under each question, with links to the code or docs that back them. When an
   answer changes a design, the design doc in this folder is updated too, and the question links to
   the change.

## Read first

| File                                                                                                                                                                                   | What it answers                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [`expo-client.md`](expo-client.md)                                                                                                                                                     | How the Expo app signs in, which HTTP endpoints exist today, what's missing, and the plan for chat.                    |
| [`behaviour-examples.md`](behaviour-examples.md)                                                                                                                                       | Every item in `docs/behavioural_examples.md` mapped to a backend design, a status, and the Cloudflare piece behind it. |
| [`../project/purpose.md`](../project/purpose.md)                                                                                                                                       | Product vocabulary: agent, address, home, item, receipt, place, wake.                                                  |
| [`../architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md`](../architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md) | Why each agent and each place is its own Durable Object, and what lives where.                                         |

## Status words used here

- **Built:** committed on `feature/agents-and-places` (not yet merged to `main`) and covered by tests.
- **Planned:** designed in `features/<feature>/NEXT.md` or here, not built.
- **Open:** needs a decision from Sam before it can be designed.
