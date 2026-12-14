# AI Agent Guidelines & Upstream Synchronization Strategy

> **For all AI Coding Agents (Cursor Agent, Claude Code, Cline, Antigravity, Copilot, Codex, OpenCode):**  
> This repository is a custom extension of the upstream open-source project **FreeLLMAPI**. Read and strictly follow the architecture rules and synchronization workflow defined below before making any changes.

---

## 1. Repository Topology

| Remote Name | Repository URL | Purpose |
| :--- | :--- | :--- |
| **`origin`** | `https://github.com/td685548-sketch/freellmapi-custom.git` | **Main Workspace**: Where custom features, invite-system, and extensions live. All feature commits are pushed here. |
| **`upstream`** | `https://github.com/tashfeenahmed/freellmapi.git` | **Original Source**: The official FreeLLMAPI repository. Used strictly as a read-only source for pulling updates and bug fixes. |

---

## 2. Zero-Conflict Modular Design Rules (MANDATORY)

When implementing custom features (e.g., Invite Code System, Multi-User RBAC, Per-User Quotas):

### Rule 1: Standalone Files First
- **Services**: Create new files under `server/src/services/` (e.g. `invites.ts`, `user-quotas.ts`). Do not bloat existing service files like `auth.ts` or `proxy.ts`.
- **Routes / Controllers**: Create new router files under `server/src/routes/` (e.g. `invites.ts`).
- **Database Migrations**: ALWAYS generate a new timestamped migration file under `server/src/db/migrations/` (e.g., `YYYYMMDD_HHMMSS_custom_invites.ts`). **NEVER modify existing upstream migration files.**
- **Frontend Components**: Create dedicated components or pages under `client/src/` (e.g. `client/src/pages/Invites.tsx`).

### Rule 2: Minimal Touch Points on Upstream Files
When connecting your custom module to the existing application:
- Only touch the entry points (e.g., adding `app.use('/api/invites', invitesRouter)` in `server/src/app.ts`, or adding a navigation tab in the sidebar).
- Keep changes to existing files small, clean, and isolated.
- **NEVER** reformat, lint-fix, or refactor unrelated upstream code.

### Rule 3: Backward Compatibility with Existing Deployments
- Preserve all existing public endpoints (`/v1/*`, `/livez`, `/readyz`, `/api/ping`).
- Ensure single-user Docker / local deployment setups continue to function without errors.

---

## 3. Upstream Synchronization Workflow

Whenever instructed to "update from upstream", "sync with main repo", or pull latest changes from the original repository:

### Step 1: Pre-Sync Check
Ensure the local working directory is clean:
```powershell
git status
```
If there are uncommitted changes, commit or stash them before proceeding.

### Step 2: Fetch and Merge Upstream
```powershell
# 1. Fetch latest commits and tags from official upstream
git fetch upstream

# 2. Merge upstream/main into the current working branch (main)
git merge upstream/main
```

### Step 3: Conflict Handling (If Any)
Due to Rule 1 and Rule 2, merge conflicts should be rare. If a conflict occurs on an entry point (e.g., `server/src/app.ts` or `package.json`):
1. **Preserve Both**: Keep upstream's updates while preserving the custom router mounting or package dependency.
2. **Do Not Drop Custom Features**: Never discard custom modules in favor of upstream defaults.
3. Test the build immediately:
   ```powershell
   npm run build
   npm run test
   ```

### Step 4: Push Merged State to Origin
```powershell
git push origin main
```

### Step 5: Advance `.upstream-base` (MANDATORY after a manual sync)
The daily `Upstream sync` workflow diffs `.upstream-base` against `upstream/main`.
If a manual merge lands upstream commits without rewriting `.upstream-base`, every
later run re-proposes work that is already on `main`, the patch can never apply,
and the drift looks like a clean "up to date" state:

```powershell
# The upstream tip you just merged (e.g. the second parent of the merge commit):
git rev-parse <upstream-sha> > .upstream-base
git commit -am "chore(upstream): advance base to <short-sha>"
```

Verify the recorded sha really was merged: `git merge-base --is-ancestor <sha> main`.

---

## 4. Spec Kit & SDD Workflow

This repository uses **Spec Kit** for Specification-Driven Development:
- Configuration: `.specify/`
- Constitution: `.specify/memory/constitution.md`
- Skills: `.cursor/skills/`, `.claude/skills/`, `.clinerules/workflows/`

When asked to implement a new feature:
1. Run `/speckit-specify <description>` to generate the specification.
2. Run `/speckit-plan` to design the technical architecture.
3. Run `/speckit-tasks` to break down into actionable tasks.
4. Run `/speckit-implement` to execute code changes following the Zero-Conflict rules above.

---

## 5. Branching, Pull Request & Merge Workflow (MANDATORY)

To keep the `main` branch stable, ensure clean CI validation, and preserve full traceability:

### Rule 1: One Dedicated Branch/Worktree per Feature or Fix (Protect Root `main`)
**Never commit or push features or fixes directly to `main`. Every new feature, bug fix, or independent maintenance task gets its own dedicated branch from the latest `origin/main` inside an isolated Git worktree.** This applies to 9Router integration too; there is no shared integration-branch exception.

**Mandatory Pre-Edit Sync (`origin/main`):** Before starting any code edits, agents **MUST** run `git fetch origin` and ensure the branch they are editing contains the latest `origin/main` (either create the worktree branch directly off `origin/main` or merge/rebase `origin/main` into an existing task branch if continuing prior work), because `main` on the official GitHub repo (`origin/main`) is always the latest live running code.

Because the primary root checkout (`D:\FreeLLMAPI`) serves as the **Live Local Production Server**, **NEVER switch the root checkout away from `main`**. Always create an isolated worktree for feature or fix branches:

```powershell
git fetch origin
git worktree add .worktrees/<short-slug> -b <type>/<short-description> origin/main
# Examples: feat/support-service-desk, fix/kiro-client-version, chore/branch-policy
# Codex-created branches use the codex/ prefix by default.
```

- Do not reuse `feat/9router-integration` or another completed task's branch for new work.
- Keep one task's follow-up review corrections on that task's dedicated branch and PR. Start a new branch for a different feature or fix.
- Never share an active branch between independent tasks or parallel agent assignments. Each implementation agent uses its own branch/checkout; the reviewer integrates accepted commits into the feature's review branch.
- Before switching, preserve pending work. If the current checkout contains unrelated changes, use a suitable isolated checkout rather than resetting, stashing, or moving someone else's work.
- One feature/fix scope per PR, targeting `main`. Reuse a PR only for follow-up changes to that same task; never append another task to an unrelated open PR.
- Existing open PRs keep their current branches until completed; do not rename, overwrite, or merge them merely to start a different task.
- Run the required tests/build and require green CI before merging. Branch isolation does not relax validation or authorize an automatic merge.

### Rule 2: Verify Tests and Build
Before committing or creating a PR, verify that the workspace passes all tests and builds:
```powershell
npm run test
npm run build
```

### Rule 3: Push Branch and Create Pull Request
Push the branch to `origin` and use the GitHub CLI (`gh`) to open a Pull Request targeting `main`:
```powershell
git push -u origin <branch-name>
gh pr create --base main --head <branch-name> --title "<type>(<scope>): <summary>" --body "<description of changes>"
```

### Rule 4: Merge PR, Enforce Strict 1:1 Local `main` Parity & Deploy
**Whatever is on GitHub `main` (`origin/main`) MUST be 100% identical on local `main` at all times so local production deployments stay clean and reliable:**
- Local `main` in the root workspace (`D:\FreeLLMAPI`) must always match `origin/main` commit-for-commit (`HEAD == origin/main`) with a completely clean tracked working tree.
- Never leave local-only commits, uncommitted tracked edits, stashes, or merge conflicts on local `main`.
- Immediately after merging a Pull Request into `main` on GitHub, synchronize local `main` to match `origin/main` identically, rebuild/redeploy the local server, and clean up the feature worktree:
```powershell
gh pr merge <pr-number-or-branch> --merge
git -C D:\FreeLLMAPI fetch origin
git -C D:\FreeLLMAPI checkout main
git -C D:\FreeLLMAPI reset --hard origin/main
# Rebuild production bundle & reload local server (runs backup + npm run build + PM2 reload):
flm deploy
# Remove completed worktree if applicable:
git worktree remove .worktrees/<short-slug>
```

---

## 6. GitHub Terms of Service, CI Safety & Abuse Prevention Guidelines (MANDATORY)

> **CRITICAL LESSON FROM INCIDENT (11/2026):**  
> Read the complete post-mortem and compliance rules in [`docs/GITHUB_COMPLIANCE_AND_SAFETY_GUIDE.md`](docs/GITHUB_COMPLIANCE_AND_SAFETY_GUIDE.md). All AI agents and developers must strictly follow these safeguards:

### Rule 1: Zero Tunneling or Prohibited Utilities in CI Workflows
- **NEVER** download, run, or package tunneling binaries (such as `ngrok`, `cloudflared`, `frp`, `pinggy`, `tor`, or reverse shells) on GitHub Actions runners.
- Any project requiring external network tunneling tools or native APK assembly with third-party network binaries must build **100% locally** on development machines via scripts, never on cloud CI runners.

### Rule 2: Ban on Binary Executables in Git Tracking
- **NEVER** commit executable binary files (`.apk`, `.so`, `.exe`, `.dll`, `.ipa`, `.idsig`) into Git repositories.
- Always enforce proper exclusions in `.gitignore`. Distribute binaries only through official GitHub Releases.

### Rule 3: Neutral Technical & Academic Documentation
- **NEVER** use aggressive or blacklisted scraping/proxy terminology in public `README.md` or repository descriptions (e.g., *"Bypass Cloudflare"*, *"Bypass bot protection"*, *"Residential proxy farm"*, *"Scraping tools"*).
- Always use standard software engineering and academic language (e.g., *"Local Development & Testing Gateway"*, *"Network Sockets Research"*, *"Resilient HTTP Client"*).

### Rule 4: No Rapid-Fire Ban Evasion Accounts
- If an account is suspended or under manual review, **DO NOT** create alternate accounts and immediately push dozens of repositories from the same environment/IP. This triggers GitHub's automated abuse filters, secondary rate limits, and cascading suspensions.
- Resolve account issues through official support channels with clear academic and educational context.

---

## 7. Environment-Specific Outbound Routing (Local Tunnel Server vs. Cloud Hosting)

This repository runs across two distinct runtime topologies that share the same `main` branch but have different network routing characteristics:

| Runtime Environment | Detection Signals | Outbound Provider Transport |
| :--- | :--- | :--- |
| **Cloud Hosting (`Render` + `Turso`)** | `RENDER=true`, `RENDER_SERVICE_ID`, `FREEAPI_DB_DRIVER=turso`, or `*.onrender.com` | Preserves `PROXY_MODE=fetch-relay` (`PROXY_URL` + `FETCH_RELAY_TOKEN`) exactly as configured in cloud environment variables. |
| **Local Production Server (`SQLite` + Tunnel Ingress)** | Local SQLite (`!tursoEnabled`) with local tunnel ingress (`PUBLIC_APP_URL` on `*.ts.net` / loopback `TRUST_PROXY`) | Automatically uses **direct outbound routing** (`server/src/custom/local-tunnel-direct-outbound.ts`) to eliminate unnecessary extra-hop relay latency. |

### Mandatory Rules for AI Agents:
1. **Scoped exclusively to Local Tunnel Deployments**: Direct outbound optimization (`applyLocalTunnelDirectOutbound`) must **NEVER** disable or alter `PROXY_MODE=fetch-relay` on Render or Turso cloud deployments (`isCloudHostedEnvironment` always takes precedence and returns untouched).
2. **Runtime Override Support**: Keep `FREEAPI_LOCAL_DIRECT_OUTBOUND` (`1` = force direct outbound locally, `0` = keep `fetch-relay` active locally as a fallback route during upstream ISP maintenance) functional and covered by unit tests (`server/src/__tests__/custom/local-tunnel-direct-outbound.test.ts`).
3. **Zero-Conflict Placement**: Keep environment-specific transport policies isolated under `server/src/custom/` with only a single startup hook in `server/src/index.ts`; never rewrite upstream `server/src/lib/proxy.ts`.


