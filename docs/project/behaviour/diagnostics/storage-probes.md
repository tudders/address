---
fact: diagnostics/storage-probes
owner: diagnostics
---

# Storage probes

## Fact

An authenticated user can verify D1, R2, and KV wiring with short-lived, owner-isolated diagnostic
data, while partial and orphaned state remains visible for diagnosis.

## Examples

- Given a probe is created, matching D1 metadata, R2 content, and a KV status marker are written.
- Given the D1 write fails after the R2 write, the object is removed and no KV marker is created.
- Given one owner inspects or lists probes, another owner's records and values are not exposed.
- Given a probe is deleted, its R2 and KV values are removed before its D1 metadata.

## Contract anchors

- Domain vocabulary: `src/lib/modules/diagnostics/domain/storage-probe.ts`
- Storage ports: `src/lib/modules/diagnostics/ports/`
- Application behaviour: `src/lib/modules/diagnostics/application/`
- Proof: `src/lib/modules/diagnostics/application/storage-probes.test.ts`
