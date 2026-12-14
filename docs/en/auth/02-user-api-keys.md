# Personal API keys (`sk-flm-…`)

**← [Domain overview](OVERVIEW.md)** · [Roles and invites →](01-roles-and-invite-registration.md)

A third inference credential kind, added by this fork alongside upstream's unified key and the client-profile (`sk-cp-…`) key: one key per dashboard account, so several people can share a router without sharing one string.

Implementation: [`server/src/services/user-keys.ts`](../../../server/src/services/user-keys.ts) (storage) and [`server/src/routes/user-keys.ts`](../../../server/src/routes/user-keys.ts) (HTTP). Resolution happens in [`server/src/lib/system-prompt.ts:62`](../../../server/src/lib/system-prompt.ts#L62), inside `resolveAuth`.

## Format and storage

| | |
|---|---|
| Shape | `sk-flm-` + 48 lowercase hex chars (`crypto.randomBytes(24)`) — 55 chars total ([user-keys.ts:36](../../../server/src/services/user-keys.ts#L36)) |
| Stored | `key_hash` = SHA-256 of the full key, `UNIQUE`, indexed ([migration:44](../../../server/src/db/migrations/20261031_155642_custom_user_roles_and_keys.ts#L44)) |
| Shown | Once, in the mint response. Nothing recoverable is kept — the plaintext is never written. |
| Displayed later | `key_prefix` = first 11 chars + `…` + last 4, e.g. `sk-flm-3f0a…9b2e` ([user-keys.ts:39](../../../server/src/services/user-keys.ts#L39)) |
| Lookup | Hash the presented token and match `key_hash`; revoked rows return `null`, indistinguishable from an unknown key ([user-keys.ts:110](../../../server/src/services/user-keys.ts#L110)) |

Unlike provider keys, user keys are **hashed, not AES-256-GCM encrypted**: they are one-way credentials, so `ENCRYPTION_KEY` rotation does not affect them. The `encrypted_key` column in `user_api_keys` is declared but never written — treat it as reserved, and note that a DB dump therefore cannot re-export these keys either.

`user_id … ON DELETE CASCADE`: deleting an account removes its keys. `invite_codes.created_by` cascades the same way, so removing an admin orphans nothing but does erase who issued which invite.

## Endpoints

All of these are dashboard-session routes, scoped to the caller — a key is never valid on `/api/*` ([`requireAuth`](../../../server/src/middleware/requireAuth.ts) only accepts session tokens). Since Phase 2 of the httpOnly-cookie move the browser dashboard authenticates with the `flm_session` httpOnly cookie (set by `/api/auth/login` and the other mint endpoints) plus the `X-CSRF-Token` double-submit header on mutations; non-browser clients can still send `Authorization: Bearer <session token>` (a token minted before Phase 2, or one read from the `Set-Cookie` header of a mint response with `curl -c`/`-b`) and skip the CSRF header. Mounted at `/api/user` with `requireAuth` and **no permission gate** ([server/src/custom/register.ts:99](../../../server/src/custom/register.ts#L99)), so members manage their own keys and read their own usage without holding any grant.

| Method | Path | Effect |
|---|---|---|
| `GET` | `/api/user/session` | Caller's `{ email, role, userId, isPrimary, permissions }` ([server/src/routes/user-keys.ts:21](../../../server/src/routes/user-keys.ts#L21)) — the fork's way to read role and grants without touching upstream's `/api/auth/*` responses. `client/src/custom/use-session.ts` is the only consumer |
| `GET` | `/api/user/keys` | Caller's keys, newest first, with `revoked` and `lastUsedAt` |
| `POST` | `/api/user/keys` | `{ name? }` → `201 { key: { id, key, keyPrefix, name, createdAt } }`; plaintext appears only here |
| `DELETE` | `/api/user/keys/:id` | Sets `revoked = 1` for a key owned by the caller; `404` if it is another user's key or already revoked |
| `GET` | `/api/user/analytics` | `?days=1..90` (default 30) → `{ analytics }`: the caller's totals, per-day series and top models from `requests.user_id` ([`routes/user-analytics.ts`](../../../server/src/routes/user-analytics.ts)); no grant needed |
| `GET` | `/api/user/usage` | Caller's own current-month `{ requests, tokens, rpmLimit }` ([server/src/routes/user-keys.ts:71](../../../server/src/routes/user-keys.ts#L71)); the admin-wide view is `GET /api/admin/users/usage`, which needs `manage_users` ([05](05-admin-user-management.md)) |

There is no endpoint that lists or revokes *another* user's keys, and no un-revoke.

`POST /api/auth/register` auto-mints one key named `Default Key` for the new member and prints it in the response body ([server/src/custom/auth.ts:23](../../../server/src/custom/auth.ts#L23)) — see [the registration flow](01-roles-and-invite-registration.md#registration-flow).

## Where a user key is accepted

`resolveAuth` returns `{ kind: 'user', userId, email, systemPrompt: null }`, so every surface that authenticates through it accepts these keys:

| Surface | Route | User key |
|---|---|---|
| `/v1/chat/completions`, `/v1/completions`, `/v1/embeddings`, images / video / audio | [server/src/routes/chat-completions.ts:1745](../../../server/src/routes/chat-completions.ts#L1745) | ✅ |
| `/v1/responses` (Codex CLI) | [server/src/routes/responses.ts:692](../../../server/src/routes/responses.ts#L692) | ✅ |
| `/v1/messages` (Claude Code, Anthropic SDKs) | [server/src/routes/anthropic.ts:215](../../../server/src/routes/anthropic.ts#L215) | ✅ |
| `/v1beta` (Gemini CLI) | [server/src/routes/gemini.ts:58](../../../server/src/routes/gemini.ts#L58) | ✅ |
| `/v1/moderations` | [server/src/routes/moderation.ts:12](../../../server/src/routes/moderation.ts#L12) | ✅ |
| `/mcp` | [server/src/routes/mcp.ts:638](../../../server/src/routes/mcp.ts#L638) | ❌ unified key only |
| Ollama emulation | [server/src/routes/ollama.ts:56](../../../server/src/routes/ollama.ts#L56) | ❌ unified key only |
| `/v1/t/<token>` URL tokens | [server/src/routes/url-tokens.ts:32](../../../server/src/routes/url-tokens.ts#L32) | ❌ substitutes the unified key; the URL token is the credential |
| `/api/*` dashboard | [server/src/middleware/requireAuth.ts](../../../server/src/middleware/requireAuth.ts) | ❌ session token only |

Send it as `Authorization: Bearer …` or `x-api-key`; `x-goog-api-key` and Gemini's `?key=` also resolve ([extractApiToken](../../../server/src/routes/proxy.ts#L82)). Prefer headers — a key in a query string lands in shell history and proxy logs.

```bash
curl -s "$BASE/v1/chat/completions" \
  -H "Authorization: Bearer $FLM_USER_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"hi"}]}'
```

A member's key routes through the same catalog, fallback chain, sticky sessions and provider pool as the unified key. It grants no model restriction and no chain restriction; it does carry an identity, which is what makes the per-user RPM limit and the request counter below possible.

## What is enforced, and where the edges are

`app.use('/v1', userInferenceGate)` ([server/src/custom/register.ts:89](../../../server/src/custom/register.ts#L89)) runs before upstream's inference routes and, for a `sk-flm-…` bearer token, does two things ([server/src/middleware/user-rate-limit.ts:17](../../../server/src/middleware/user-rate-limit.ts#L17)):

- **Per-user RPM limit.** `user_api_keys.rpm_limit` (default `60`) is a sliding 60-second window per `userId`; over the cap the gate answers `429 user_rate_limit_exceeded` and every response carries `X-RateLimit-Limit-User-RPM` / `-Remaining-` / `-Reset-`. `PUT /api/admin/users/:id/quota` changes it, 1..1000 ([05](05-admin-user-management.md)).
- **Daily / monthly allowances.** Optional per-account limits on requests and tokens per UTC day and month, stored in the database (`custom_usage_quotas`, `custom_usage_counters`), so unlike the per-minute window they survive a restart. Over a limit the gate answers `429 insufficient_quota` / `user_quota_exceeded` with `Retry-After`. Set by an operator with `edit_user_quotas`; see the 2026-11-06 entry in the [changelog](CHANGELOG.md).
- **Monthly request counting.** On any response under 400 it upserts `user_monthly_usage` for `YYYY-MM`, best-effort inside a `try`/`catch` that swallows failures. Read it back at `GET /api/user/usage` or, for everyone, `GET /api/admin/users/usage`.

Four things to know about it, all read off the code:

- **The gate only recognises `Authorization: Bearer sk-flm-…`.** [`extractBearer`](../../../server/src/middleware/user-rate-limit.ts#L5) matches that one header shape, so the same key presented as `x-api-key` or `x-goog-api-key`, or in Gemini's `?key=` — all shapes [`resolveAuth`](../../../server/src/lib/system-prompt.ts#L62) accepts, on `/v1`, `/v1/messages` and `/v1beta` alike — reaches inference unchecked: the request succeeds, no RPM check runs, nothing is counted. Treat the limit as a courtesy counter for well-behaved clients, not an enforcement boundary — the real ceilings are the per-IP proxy limiter (`PROXY_RATE_LIMIT_RPM`, default 120) and the upstream providers' own quotas.
- **The window is in-process memory** (`Map` in [`user-quotas.ts:4`](../../../server/src/services/user-quotas.ts#L4)). A restart clears it, and replicas behind a load balancer each count their own traffic, so the effective cap is `limit × replicas` with a free refill on deploy.
- **`tokens` are recorded since the per-user analytics change.** The gate attributes the request to the account (`ClientContext.userId`); `logRequest` stamps `requests.user_id` and tallies the tokens of successful rows, and the gate books that tally into `user_monthly_usage.tokens` with the request count it already writes (no extra write). Only traffic arriving with a personal key is attributed; rows older than the change have `user_id` NULL. There is still no money figure per person.
- **Revoked or unknown `sk-flm-…` bearer tokens are rejected by the gate with `401 invalid_api_key`**, which is a different answer from upstream's unified-key path and happens *before* `resolveAuth` runs.

Also unchanged: **no expiry** on a key, and no way to scope one to a model or an endpoint.

## What is not enforced

Verified against the current code — do not document or sell these as features:

- **No per-user *cost* attribution.** Per-account *usage* exists (requests, tokens, errors, latency, models over the retained window: `GET /api/admin/users/:id/analytics`, and `GET /api/user/analytics` for the caller), but the main Analytics page still reports the instance as one tenant and nothing prices a token. The `role` that [`validateUserApiKey`](../../../server/src/services/user-keys.ts#L134) also reads is dropped by `resolveAuth`'s user branch ([`system-prompt.ts:65`](../../../server/src/lib/system-prompt.ts#L65)), so a member key and an admin key are indistinguishable to the inference pipeline itself.

## Cost of using one

Every authenticated inference request with a user key runs `SELECT` on `key_hash` **plus** a `UPDATE … last_used_at` write, best-effort and inside a `try`/`catch` that swallows lock and concurrency errors ([user-keys.ts:126](../../../server/src/services/user-keys.ts#L126)). On local SQLite that is negligible; on the hosted [Turso](../deployment/03-turso.md) driver, where each query is a blocking network round trip, it is two extra trips per request. `lastUsedAt` is therefore approximate — a lost write is silently ignored.

## Verification

`server/src/__tests__/custom/surface.test.ts` covers the happy path end to end: invite registration mints the first key, it authenticates `/v1/chat/completions`, `/api/user/keys` lists it, `DELETE` revokes it, and the same key then answers `401 invalid_api_key`. The ownership scoping and the disposable-Turso persistence check lost their focused suites in the custom test cleanup (`e02a6326`), so `server/src/services/user-keys.ts` is the source of truth for those.
