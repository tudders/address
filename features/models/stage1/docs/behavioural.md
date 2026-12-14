# Models stage 1 — behaviour

## Vocabulary

| Term           | Meaning                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| **Provider**   | A company whose models an owner can pay for with their own account (OpenRouter today).                      |
| **Model key**  | One of the organisation's connections to a provider, chosen for an agent. The agent thinks on it.           |
| **Model list** | The models the provider currently offers on that key, as the provider describes them, kept for a few hours. |
| **Capability** | What a model can do: use tools, search the web, reason, answer in a set structure, see images.              |
| **Tier**       | Economy, standard, or flagship, by the model's price.                                                       |
| **Task**       | A kind of thinking an agent does: reply, plan, classify, summarise, reason, extract.                        |
| **Route**      | The models a task tries, in order. The first is the choice; the rest are fallbacks.                         |
| **Default**    | The route the app proposes for a task from the model list, until the owner chooses.                         |

## Definitions of done

1. As an owner, I want my agent's models to come from my provider's own current list, so that new
   models, retired models, and price changes reach me without anyone changing the app.
2. As an owner, I want to see what each model can do and what it costs before I choose it, so that I
   pick a model that can do what the task needs at a price I accept.
3. As an owner, I want to choose and order the models for each task from that list, so that my agent
   thinks the way I want.
4. As an owner, I want it to be impossible to miss that an agent has no model key, so that I never
   wonder why it isn't answering.
5. As an owner, I want to switch my agent to another provider by connecting that provider and choosing
   it as the key, so that I am not tied to one company.
6. As an owner, I want my agent to keep thinking when the provider's list cannot be read for a while,
   so that a provider hiccup does not stop my agents.

## Acceptance examples

### The list comes from the provider (1)

- Given Scout's key is an OpenRouter connection, when Sam opens Scout's Thinking page, the models shown
  are the ones OpenRouter lists for that key, with OpenRouter's current prices.
- Given the provider starts listing a new model, when its cached list next refreshes, the new model
  can be chosen, and no deploy happened.
- Given Scout's `reply` route starts with a model the provider no longer lists, when Scout thinks, that
  model is skipped and the next one answers; the Thinking page marks it "no longer offered".

### What a model can do (2)

- Given a model whose provider says it supports tools and web search, its entry shows the "tools" and
  "search" badges and its price per million tokens in and out.
- Given a model with no price, it shows "free".
- Given a model that only makes images, it is not in the list.
- Given the provider lists 300 models, Sam can find one by typing part of its name or maker, and the
  list is grouped as economy, standard, and flagship.
- Given a model that always reasons, it shows "always reasons", and its detail lists the efforts it
  accepts and its default.
- Given Sam opens a model's detail, it shows everything the provider says about it: what it takes in
  and gives out, its limits, every price (per token, per request, per search), its knowledge cut-off,
  whether the provider moderates it, the provider's published benchmarks with their source, and the
  provider's original description of the model.
- Given a model in Scout's route that the provider will retire on 1 February, Scout's Thinking page
  flags it with that date from the moment the provider announces it.

### Calls follow what the list says (2)

- Given `extract` asks for no reasoning and the chosen model's reasoning cannot be turned off, the
  call asks for the lowest effort the model accepts, and the answer is not cut off by reasoning.
- Given a task's answer cap is larger than the model's largest answer, the call asks for the model's
  largest answer, and the budget reserves for that.

### Choosing (3)

- Given Sam has chosen nothing for Scout, each task shows its default, labelled as such: models that
  have what the task needs, ordered by the provider's quality figure then price (free ones included), with a second maker among the fallbacks.
- Given the `plan` task needs answers in a set structure, a model without that capability is never in
  its default, and choosing one shows "This model can't answer in the structure plan needs" and is
  not saved.
- Given Sam picks Sonnet first and Haiku second for Scout's `reply`, Scout's replies try Sonnet, then
  Haiku; every other agent keeps its own routes.
- Given Sam picks a free model for `extract`, it is saved and shown with the "free" badge.

### No key (4)

- Given Scout has no model key, Scout's page shows a banner, "Scout can't think yet: choose a model
  key", that links to Scout's Thinking page, and the Models and budget card shows a warning.
- Given Sam chooses a key for Scout, the banner and the warning are gone the next time the page loads.
- Given the organisation has no provider connected at all, the banner links to Integrations instead,
  saying "Connect a model provider".
- Given Scout has no key and Sam sends a message, it is refused with "No model key is connected", as
  today.

### Switching provider (5)

- Given a second provider that implements the model contract is connected, when Sam chooses it as
  Scout's key, Scout's Thinking page lists that provider's models, and Scout's next thought is answered
  by one of them. Nothing else about Scout changes.
- Given Scout's saved routes name models the new provider does not list, those routes are shown as
  "not offered by this provider" and the task falls back to its default until Sam chooses again.

### When the list cannot be read (6)

- Given the provider's list cannot be fetched and a list from earlier today is cached, Scout keeps
  thinking on the cached list, and the Thinking page says when it was last refreshed.
- Given the list cannot be fetched and nothing is cached, Scout's thought is refused with "The model
  provider's list could not be read just now", no model is called, and the message can be retried.

## Admin behaviour

- Only an organisation admin can change an agent's models or key, as today. Any member can see them.
- The model list belongs to the connection: every agent on the same key sees the same list.
