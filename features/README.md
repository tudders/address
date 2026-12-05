# Feature stages

`feature-builder` owns feature delivery records. Each feature has a stable name and each stage locks
its delivery contract before code begins:

```text
features/<feature-name>/stage<n>/docs/
  plan.md
  behavioural.md
  E2E.md
  models.md
```

`stage1` is the foundation vertical slice. Later stages may expand horizontally within that feature.
Cross-feature work is a shared service with an explicit owner and consumer-adoption stages.

`models.md` is a model diff linked to [`docs/project/model.md`](../docs/project/model.md), which
remains the global product-model source of truth. Once locked, it names the domain types created or
updated under `src/lib/modules/<context>/domain/`; those types are the executable product model.
