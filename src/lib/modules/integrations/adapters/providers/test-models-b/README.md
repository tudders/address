# Test models B (E2E only)

The second E2E model provider (models stage 1), for switching provider: the same engine as
`test-models-a` (`../_test-models/`) over a different list, sharing none of its models. `testOnly`:
outside `APP_ENV=test` it does not exist.

The list (`../_test-models/models.ts`, `testModelsB`):

| Id                    | Name         | Maker  | Tier     | Notes                                   |
| --------------------- | ------------ | ------ | -------- | --------------------------------------- |
| `openai/gpt-5.4-mini` | GPT-5.4 Mini | openai | economy  | tools, search, structured output        |
| `openai/gpt-6.2-sol`  | GPT-6.2 Sol  | openai | standard | tools, search, structured output, AA 57 |
| `x-ai/grok-4.7`       | Grok 4.7     | x-ai   | standard | tools, search, structured output, AA 35 |
| `meta/muse-ember`     | Muse Ember   | meta   | economy  | tools, search, structured output, AA 36 |

The key steers it as it does A: `drop:<model-id>`, `fail-list`, `call:<tool>`.
