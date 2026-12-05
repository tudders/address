# Diagnostics module

This bounded context owns short-lived wiring probes used to verify that a deployed application can
write, read, and delete relational metadata in D1, object payloads in R2, and ephemeral markers in
KV.

A **storage probe** is one user-owned diagnostic record. Its metadata lives in D1 and its text
payload lives in R2, and a JSON status marker lives in the dedicated `DIAGNOSTICS_KV` namespace.
The application layer coordinates all three ports; routes never call Cloudflare bindings directly.
These probes are operational test data, not product data, and may be deleted at any time.

The diagnostics page lists each owner's D1 rows, R2 objects, and KV keys independently (up to 50
from each store) so partial writes, missing values, and orphaned entries remain visible.

A **database inventory** is the second, unrelated probe this context owns: every table and view the
environment's D1 database actually holds, with its columns and row count, read live from
`sqlite_master` through the `DatabaseInspector` port. It answers whether the migrations someone
generated are the migrations that ran here, which is the first question when a deployed feature
fails on a missing table. It is read-only and owner-independent — it describes the database, not
anyone's rows.

The page also hosts the integrations operation runner, which belongs to the `integrations` context
and is composed by the route from that module's public entries.
