# Legacy slice guidance

New feature stages are defined by `feature-builder` under
[`features/<feature-name>/stage<n>/docs/`](../../../features/README.md). Do not create new slice
definitions in this directory.

Each stage locks `plan.md`, `behavioural.md`, `E2E.md`, and `models.md` before implementation. The
feature-local model document is a diff aligned with [`../model.md`](../model.md), not another global
source of truth.
