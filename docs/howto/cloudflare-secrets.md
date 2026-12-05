# Cloudflare secrets

Use Cloudflare Worker secrets for credentials, signing keys, and tokens needed by the deployed
application. Cloudflare encrypts these values and makes them available to the Worker as bindings
without storing them in Git or `wrangler.jsonc`.

Run these commands from the repository root. They use the Worker and production bindings declared
in the default `wrangler.jsonc`.

## Check the target account

Before changing a secret, confirm that Wrangler is authenticated with the intended Cloudflare
account:

```powershell
bunx wrangler whoami
```

Do not pass `--config wrangler.local.jsonc`. That configuration and its Miniflare state are for
local development only.

## Generate and store a random secret

The following PowerShell commands generate 32 cryptographically random bytes, encode them as
Base64, and send the value to Wrangler through standard input. Replace `BETTER_AUTH_SECRET` with the
binding key required by the application.

```powershell
$secretBytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($secretBytes)
$secretValue = [Convert]::ToBase64String($secretBytes)
$secretValue | bunx wrangler secret put BETTER_AUTH_SECRET
Remove-Variable secretValue, secretBytes
```

This keeps the value out of the command arguments and shell history. It does not make the value
recoverable later: save a copy in an approved password manager if the credential must also be used
outside the Worker.

`wrangler secret put` creates or replaces the binding and immediately deploys a new Worker version.
Running it again with the same key rotates the secret.

To store an existing value instead, let Wrangler prompt for it:

```powershell
bunx wrangler secret put STRIPE_SECRET_KEY
```

Never put the value in `wrangler.jsonc`, `.env.example`, `.dev.vars.example`, a command argument, a
commit, or a pull request.

## Read secret keys and metadata

List the deployed Worker's secret keys and their types in a readable format:

```powershell
bunx wrangler secret list --format pretty
```

Use JSON when another command or script needs the metadata:

```powershell
bunx wrangler secret list --format json
```

For example, select the key and type fields in PowerShell:

```powershell
bunx wrangler secret list --format json |
	ConvertFrom-Json |
	Select-Object name, type
```

Or check whether one key exists:

```powershell
bunx wrangler secret list --format json |
	ConvertFrom-Json |
	Where-Object { $_.name -eq 'BETTER_AUTH_SECRET' }
```

Cloudflare returns only metadata such as the secret key and binding type. Neither Wrangler nor the
Cloudflare dashboard can reveal the stored secret value. If a value is lost, generate a replacement
and rotate the secret with `wrangler secret put`.

## Local development

Put local-only values in `.dev.vars`, which this repository ignores:

```dotenv
BETTER_AUTH_SECRET=local-development-value
STRIPE_SECRET_KEY=local-test-value
```

Keep only empty values or safe placeholders in `.dev.vars.example`. Local values and Miniflare
state are separate from deployed Cloudflare secrets.
