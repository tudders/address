# Test models A (E2E only)

A model provider for the E2E run (models stage 1). It implements the `ai.generate` contract
(`chat.converse`, `models.list`) over a fixed, real-shaped list and answers in-process; no request
leaves the Worker. Its manifest is `testOnly`: outside `APP_ENV=test` the catalogue does not list it
and the provider loader refuses it, so it cannot be connected or run anywhere else.

The list (`../_test-models/models.ts`, `testModelsA`):

| Id                            | Name                  | Maker     | Tier     | Notes                                      |
| ----------------------------- | --------------------- | --------- | -------- | ------------------------------------------ |
| `anthropic/claude-sonnet-5.5` | Claude Sonnet 5.5     | anthropic | standard | tools, search, structured output, AA 55    |
| `anthropic/claude-haiku-5.5`  | Claude Haiku 5.5      | anthropic | economy  | tools, search, structured output, AA 37    |
| `google/gemini-3.8-flash`     | Gemini 3.8 Flash      | google    | economy  | tools, search, structured output, AA 31    |
| `anthropic/claude-opus-4.1`   | Claude Opus 4.1       | anthropic | flagship | tools, search, **no structured output**    |
| `google/gemini-nano-banana-3` | Nano Banana 3         | google    | standard | **images only** (listed, never selectable) |
| `meta/muse-ember-1.1:free`    | Muse Ember 1.1 (free) | meta      | economy  | **free**, tools, search, structured output |

The API key steers it: `drop:<model-id>` leaves a model out of the list (and refuses it in
`chat.converse`); `fail-list` makes `models.list` fail as `unavailable`. `chat.converse` answers
`<name> (<id>) answered: "<last user message>"`, streams it word by word when asked, calls the
required tool with `{}` arguments, and cites one source when asked to search. For a tool loop
(recall R2), `call:<tool>` in the key makes it call that tool when it is offered (and the choice is
not `none`, and the last message is not a tool's answer): no text and one call `{ id: 'call-1',
name, arguments: '{}' }`. After a tool's answer it says `<name> (<id>) called <tool>: "<the
answer>"`. A conversation `checkConversation` refuses is `invalid-request`.
