# Adding a third-party integration

This is the proposed repeatable workflow for adding a third-party integration. It is
written as an architecture guide first; after review it can become the basis of an
`integration-platform` skill. Xero is the worked example, not a one-off design.

## Outcome

Each integration has one provider folder containing its contract, safe UX metadata,
provider-specific types, and implementation notes. Provider secrets, OAuth token
exchange, refresh, and API calls remain in server-side code.

The provider record is the source of truth for the implementation decisions a new
integration needs: its identity, UX treatment, SDK, documentation, authentication,
scopes, entry points, delivery scope, and unanswered questions. Once approved, it
is the input to a generator that scaffolds the provider folder, installs declared
dependencies, and creates the server-side connection and credential-persistence
starting points. Generated code remains a starting point that must be reviewed.

## Standard layout

Create a provider folder under the relevant category:

```text
src/integrations/
  <category>/
    <provider>/
      document.md          # provider record and implementation plan
      integration.ts       # public, safe integration contract and entry point
      types.ts             # provider-specific types and mapping helpers
      icon.ts              # UX icon export, if a local asset is required

src/lib/modules/<domain>/adapters/<provider>/
  client.ts                # server-side provider API adapter
  credentials.ts           # server-side credential/token handling, if needed
```

The exact backend module depends on the product domain, but it must be server-only.
The browser may import safe display metadata and types; it must never receive client
secrets, refresh tokens, or an SDK instance configured with credentials.

## Provider-record schema

Start each `document.md` with a valid JSON record using these fields. Retain the
common fields for every provider; add provider-specific fields only when they encode
a real implementation decision that the common shape cannot express.

```json
{
  "id": "provider-slug",
  "category": "provider-category",
  "displayName": "Provider name",
  "status": "planned",
  "description": "The user outcome this connection enables.",
  "ux": {
    "name": "Provider name",
    "icon": { "type": "brand", "name": "provider", "fallback": "Plug" },
    "connectLabel": "Connect Provider"
  },
  "implementation": {
    "runtime": "backend",
    "package": {
      "name": "provider-sdk",
      "install": "npm install provider-sdk",
      "purpose": "Why this library is required."
    },
    "entryPoints": {
      "frontend": "src/integrations/<category>/<provider>/integration.ts",
      "backend": "src/lib/modules/<domain>/adapters/<provider>/client.ts"
    }
  },
  "documentation": [{ "title": "Provider API documentation", "url": "https://example.com" }],
  "authentication": {
    "type": "oauth2",
    "requiredEnvironmentVariables": ["PROVIDER_CLIENT_ID", "PROVIDER_CLIENT_SECRET"],
    "tokenStorage": "How credentials and tokens are stored securely."
  },
  "scope": { "initial": ["minimum-required-scope"], "notes": "Why these scopes are needed." },
  "delivery": {
    "firstRelease": ["The smallest useful end-to-end capability."],
    "openQuestions": ["Decisions that must be made before implementation."]
  }
}
```

`status` should move through a defined lifecycle such as `planned`, `in-progress`,
`connected`, `degraded`, and `retired`. Keep the `id` stable: it is the durable key
for configuration, connection records, analytics, and feature flags.

## Procedure

1. Collect the four required provider inputs: display name (for example, `Shopify`),
   the provider documentation URL, the JavaScript-library URL, and the JavaScript
   library README URL. These are the authoritative starting point for constructing
   the provider config. Category and intended first user outcome are optional inputs
   at this stage; authentication details are discovered and verified from the linked
   documentation.
2. Use those inputs to construct the provider record. The record declares the
   provider slug, UX metadata, package, documentation, authentication, scopes,
   backend entry point, and credential-storage requirements. Do not guess these
   values from the display name alone.
3. Review and approve the provider record. It is the configuration consumed by the
   generator; it may then create the standard folder structure, install the declared
   SDK/dependencies, and scaffold server-side OAuth callback, connection, and
   credential-persistence code.
4. Verify the provider's official SDK, documentation, OAuth/credential model,
   minimum scopes, redirect URLs, rate limits, webhooks, and token expiry behaviour.
5. Define the safe frontend contract in `integration.ts` and provider mapping types
   in `types.ts`. Keep tokens, SDK clients, and provider API calls in the server adapter.
6. Build the connection lifecycle: initiate authentication, handle its callback,
   select any required account or tenant, store encrypted tokens, and expose a
   connection state that the UI can render.
7. Implement one useful data flow end to end, including validation, error handling,
   observability, retry/reconnect behaviour, and tests.
8. Update the provider record whenever the SDK, scopes, data entities, UX, or
   lifecycle changes. The document must describe the shipped behaviour.

### Example input: Shopify

```text
Name: Shopify
Provider documentation: <Shopify developer documentation URL>
JavaScript library: <official Shopify JavaScript library URL>
JavaScript library README: <official library README URL>
```

The resulting config—not the raw prompt—tells the generator whether it needs an
OAuth credential store, which package to install, which environment variables and
redirect routes to scaffold, and which safe UX metadata to expose.

## Xero worked example

Xero illustrates a finance integration located at
`src/integrations/finance/xero/`. Its server adapter uses the official `xero-node`
SDK. The first release connects a Xero organisation, lets the user choose a tenant,
stores encrypted OAuth tokens, and reads agreed finance entities.

```json
{
  "id": "xero",
  "category": "finance",
  "displayName": "Xero",
  "status": "planned",
  "description": "Connect a Xero organisation to synchronise approved finance data.",
  "ux": {
    "name": "Xero",
    "icon": { "type": "brand", "name": "xero", "fallback": "Landmark" },
    "connectLabel": "Connect Xero"
  },
  "implementation": {
    "runtime": "backend",
    "package": {
      "name": "xero-node",
      "install": "npm install xero-node",
      "purpose": "Xero OAuth 2.0 and Accounting API access."
    },
    "entryPoints": {
      "frontend": "src/integrations/finance/xero/integration.ts",
      "backend": "src/lib/modules/finance/adapters/xero/client.ts"
    }
  },
  "documentation": [
    { "title": "Xero Node SDK", "url": "https://github.com/XeroAPI/xero-node" },
    { "title": "Xero developer documentation", "url": "https://developer.xero.com/documentation/" },
    { "title": "OAuth 2.0 guide", "url": "https://developer.xero.com/documentation/guides/oauth2/overview/" }
  ],
  "authentication": {
    "type": "oauth2",
    "requiredEnvironmentVariables": ["XERO_CLIENT_ID", "XERO_CLIENT_SECRET", "XERO_REDIRECT_URI"],
    "tokenStorage": "Encrypt access and refresh tokens at rest; associate them with the app account and selected Xero tenant."
  },
  "scope": {
    "initial": ["openid", "profile", "email", "offline_access", "accounting.transactions.read", "accounting.contacts.read"],
    "notes": "Request only the scopes required by released features."
  },
  "delivery": {
    "firstRelease": ["OAuth consent", "tenant selection", "encrypted token storage", "read and map agreed finance entities", "connection and reconnect UI states"],
    "openQuestions": ["Which entities are needed first?", "How is synchronisation triggered?", "What tenant and permission model governs a connection?"]
  }
}
```

## Non-negotiable guardrails

- Never put provider secrets, access tokens, or refresh tokens in browser code,
  frontend integration files, or committed provider records.
- Treat all provider responses, webhook bodies, and callback parameters as untrusted;
  validate them at the server boundary.
- Request the minimum OAuth scopes needed for the released capability.
- Persist the provider account or tenant selected by the user with the connection;
  do not infer it from a later request.
- Make revoked consent, expired tokens, rate limits, and provider outages observable
  and recoverable through clear connection states and a reconnect path.
- Keep provider-specific code behind the integration contract so the rest of the
  application does not depend directly on a vendor SDK.

## Review checklist before skill extraction

- Confirm the standard folder layout matches the actual frontend and backend module
  conventions.
- Define the exact generator interface: required provider inputs, config output,
  generated files, dependency-install command, and review/rollback behaviour.
- Decide whether the provider record should remain Markdown-embedded JSON, become a
  typed registry file, or use both with one generated from the other.
- Agree the integration status lifecycle and required connection-state vocabulary.
- Confirm the validation library and the canonical storage/encryption approach for
  provider credentials.
- Turn the procedure and guardrails into a skill only once these decisions are stable.
