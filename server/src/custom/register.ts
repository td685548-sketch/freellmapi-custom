import type { Express, NextFunction, Request, Response } from 'express';
import type { ParentPermission } from '@freellmapi/shared/permissions.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { adminUsersRouter } from '../routes/admin-users.js';
import { adminRegistrationRequestsRouter } from '../routes/admin-registration-requests.js';
import { invitesRouter } from '../routes/invites.js';
import { userKeysRouter } from '../routes/user-keys.js';
import { adminUserAnalyticsRouter, selfAnalyticsRouter } from '../routes/user-analytics.js';
import { externalAuthRouter } from '../routes/external-auth.js';
import { ssoPublicRouter } from './sso/router.js';
import { customAuthRouter } from './auth.js';
import { userInferenceGate } from '../middleware/user-rate-limit.js';
import { profileInferenceGate } from '../middleware/profile-gate.js';
import { profileAnalyticsRouter } from '../routes/profile-analytics.js';
import { usageRouter } from '../routes/usage.js';
import { profileRestrictionsRouter } from '../routes/profile-restrictions.js';
import { profileTestRouter } from '../routes/profile-test.js';
import { profileKeyRotationRouter } from '../routes/profile-key-rotation.js';
import { adminUserRequestsRouter, profileRequestsRouter, selfRequestsRouter } from '../routes/recent-requests.js';
import { usageAlertSettingsRouter } from '../routes/usage-alert-settings.js';
import { endUsersRouter } from '../routes/end-users.js';
import { profileKnowledgeRouter } from '../routes/profile-knowledge.js';
import { profileConversationsRouter, storedConversationsRouter } from '../routes/profile-conversations.js';
import { contentFilterRouter } from '../routes/content-filter.js';
import { quickAnswersRouter } from '../routes/quick-answers.js';
import { feedbackIngestRouter, profileFeedbackRouter } from '../routes/feedback.js';
import { maybeRollUp } from '../services/usage-daily.js';
import { maybeSendWeeklyReport } from '../services/usage-report.js';
import { usageReportSettingsRouter } from '../routes/usage-report-settings.js';
import { contextPolicyRouter, contextPolicySettingsRouter } from '../routes/context-policy.js';
import { starterQuotaSettingsRouter } from '../routes/starter-quota-settings.js';
import { userNotificationsRouter } from '../routes/notifications.js';
import { telegramAlertSettingsRouter } from './notifications/router.js';
import { startTelegramBotPoller } from './notifications/telegram-bot.js';
import { auditMiddleware } from '../services/audit-log.js';
import { auditLogRouter } from '../routes/audit-log.js';
import { maintenanceRouter } from './maintenance/router.js';
import { playgroundAttribution } from './playground-attribution.js';
import { guestAccessMiddleware } from '../services/guest-access.js';
import { guestAccessAdminRouter, guestInfoRouter } from '../routes/guest-access.js';
import { guestTrialRouter } from '../routes/guest-trial.js';
import { adminUserQuotaRouter, profileQuotaRouter, selfQuotaRouter } from '../routes/usage-quota.js';
import { withRoutingSettingsScope } from '../db/routing-settings-scope.js';
import { providerTiersRouter } from '../routes/provider-tiers.js';
import { performanceRouter } from './performance/router.js';
import { requireActionPermission } from './permission-actions.js';
import { guardKeyAddition } from './key-addition-guard.js';
import { cachePreferencesRouter } from '../routes/cache-preferences.js';
import { outputSaversRouter } from './output-savers/router.js';
import { statusCache } from './status-cache.js';
import { analyticsMemo } from './analytics-memo.js';
import { xGatewayRouter } from './x-gateway/router.js';
import { xGatewayConsoleRouter } from './x-gateway/console-router.js';
import { PLAYGROUND_MEDIA_PATH, xPlaygroundMediaRouter } from './x-gateway/playground-media.js';
import { xSkillsPublicRouter } from './x-gateway/skills-router.js';
import { getConfigSnapshot } from './x-gateway/config.js';
import { providerAccountsRouter } from './provider-accounts/router.js';
import { autoPingRouter } from './provider-accounts/auto-ping.js';
import { consoleStreamRouter } from './x-gateway/console-stream-router.js';
import { geminiRouter } from './x-gateway/gemini-router.js';
import { xGatewayOllamaRouter } from './x-gateway/ollama-router.js';
import { proxyWebhookRouter } from './proxy-webhook/router.js';
import { aiPlatformRouter } from './ai-platform/router.js';
import { adminTenantMembershipsRouter } from './tenant-portal/admin-router.js';
import { tenantPortalRouter } from './tenant-portal/router.js';
import { startIndexWorker } from './ai-platform/retrieval/indexer.js';
import { isPillarEnabled } from './ai-platform/flags.js';
import { extractRequestedModel, markInterruptedRuns, recordServerLocalAddress } from './ai-platform/orchestrator/engine.js';
import { runsPublicRouter } from './ai-platform/orchestrator/runs-public.js';
import { mcpApprovalsPublicRouter } from './ai-platform/mcp-client/approvals-public.js';
import { startFlowScheduler } from './ai-platform/orchestrator/scheduler.js';
import { detectWire } from './ai-platform/wire/detect.js';
import { CLIENT_PROFILE_KEY_PREFIX, resolveAuth } from '../lib/system-prompt.js';
import { extractInferenceToken } from '../middleware/user-rate-limit.js';
import { customerAiUserRouter } from './customer-ai/router.js';
import { customerAiSessionRoutingMiddleware } from './customer-ai/runtime.js';
import {
  createActivityTrackerMiddleware,
  createApiJsonCompressionMiddleware,
} from './render-resource-saver.js';
import { supportSetupCopilotRouter } from './support-setup-copilot/router.js';
import { providerIconsRouter, providerStaticIconsMiddleware } from './provider-icons/router.js';
import { requireCloudAiEntitlement } from './cloud-entitlement/gate.js';
import { aiEntitlementRouter } from './cloud-entitlement/router.js';
import { startCloudEntitlementBackgroundSync } from './cloud-entitlement/service.js';
import { quotaVouchersRouter } from './quota-vouchers/router.js';
import { scenarioRoutingMiddleware } from './scenario-routing/middleware.js';
import { scenarioRoutingRouter } from './scenario-routing/router.js';
import { publicStatusRouter } from '../routes/public-status.js';

// Everything this fork adds to the HTTP surface is wired here, so upstream's
// app.ts keeps a handful of added lines instead of edited mount statements.
//
// The gates below are registered BEFORE upstream's own mounts in app.ts so that
// granular RBAC permissions (manage_keys, manage_settings, etc.) are strictly
// enforced before upstream route handlers run.

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** Methods that change server state. `GET` is never one of them. */
export const WRITE_METHODS: readonly HttpMethod[] = ['POST', 'PUT', 'PATCH', 'DELETE'];

export interface PermissionGate {
  /** Mount prefix, matched the way `app.use` matches it. */
  path: string | string[];
  permission: ParentPermission;
  /** Restricted to these methods; omitted means every method, reads included. */
  methods?: readonly HttpMethod[];
}

/**
 * Gates on the upstream-mounted `/api/*` surfaces. A list that nothing consumes
 * is not a control, so `registerCustomRoutes` installs exactly these entries and
 * `__tests__/custom/surface.test.ts` keeps a frozen copy of them, demanding the
 * 403 independently — the failure mode being a merge that shrinks this file while
 * the app still boots and serves traffic.
 *
 * Reads stay open to any signed-in account where the member-facing dashboard needs
 * them: `PlaygroundPage` fetches `/api/profiles` for the chain picker and the
 * command palette fetches `/api/fallback`, so enforcement there is on the methods
 * that rewrite server-wide routing, catalog, or cache state. Reads whose payload
 * *is* provider-key material or install-wide quota are gated in full.
 */
export const PERMISSION_GATES: readonly PermissionGate[] = [
  { path: '/api/keys', permission: 'manage_keys' },
  { path: '/api/client-profiles', permission: 'manage_settings' },
  { path: '/api/settings', permission: 'manage_settings' },
  { path: '/api/update', permission: 'manage_settings' },
  { path: '/api/backups', permission: 'manage_backups' },
  { path: ['/api/logs', '/api/analytics'], permission: 'view_logs' },
  { path: '/api/usage', permission: 'view_usage' },

  // The key roster, its health errors, and endpoints that decrypt and spend a
  // stored provider key on demand.
  { path: '/api/health', permission: 'manage_keys' },
  { path: '/api/free-tier', permission: 'manage_keys' },
  { path: '/api/fallback/rate-limit-usage', permission: 'manage_keys' },
  { path: ['/api/fallback/token-usage', '/api/fallback/quota-forecast'], permission: 'view_logs' },

  // Server-wide configuration: writable methods only.
  { path: '/api/profiles', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/models', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/fallback', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/cache', permission: 'manage_settings' },
  { path: '/api/compression', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/savers', permission: 'manage_settings', methods: WRITE_METHODS },
  { path: '/api/premium', permission: 'manage_settings', methods: WRITE_METHODS },

  // Modality catalogs reach the same credential store as the Keys page — they can
  // create, delete, or probe a stored key — so their writes need manage_keys.
  { path: ['/api/embeddings', '/api/media', '/api/search', '/api/decisions'], permission: 'manage_keys', methods: WRITE_METHODS },

  // X Gateway (9Router integration): admin-only gateway console and API management.
  { path: '/api/thruline', permission: 'manage_x_gateway' },

  // AI Platform admin API (feature flags, overview, retrieval, MCP, output guards, orchestrator).
  { path: '/api/ai-platform', permission: 'manage_ai_platform' },
];

function installGate(app: Express, gate: PermissionGate): void {
  const enforced = requireActionPermission(gate.permission);
  const methods = gate.methods;
  const scoped = (req: Request, res: Response, next: NextFunction): void => {
    if (methods && !methods.includes(req.method as HttpMethod)) {
      next();
      return;
    }
    enforced(req, res, next);
  };
  app.use(gate.path, requireAuth, scoped);
}

export function registerCustomRoutes(app: Express): void {
  app.use(createActivityTrackerMiddleware());
  app.use('/api', createApiJsonCompressionMiddleware());
  app.use('/api/provider-icons', providerIconsRouter);
  app.use('/providers', providerStaticIconsMiddleware);

  // Mark any orphaned running orchestrator runs as interrupted without re-executing steps.
  try {
    markInterruptedRuns();
  } catch {
    // DB may not yet be initialized when createApp() is imported prior to initDb.
  }

  // Record the local server port for asynchronous orchestrator resume loopbacks.
  app.use(['/v1', '/v1beta', '/api'], (req, _res, next) => {
    recordServerLocalAddress(req);
    next();
  });

  // Public probes answer from a 5 s copy so anonymous callers cannot turn them into database load.
  app.use(['/livez', '/readyz'], statusCache);
  app.use('/api', (_req, _res, next) => withRoutingSettingsScope(next));
  // Change history: every successful dashboard write is recorded once its response has gone out.
  app.use('/api', auditMiddleware);
  // Signed-out visitors: read-only access to the views an administrator opened, before any gate.
  app.use('/api', guestAccessMiddleware);
  app.use('/api/auth/guest', guestInfoRouter);
  // The chat signed-out visitors may try (guest permission try_playground; bounded, nothing stored).
  app.use('/api/guest', guestTrialRouter);
  app.use(['/v1', '/thruline/v1'], (_req, _res, next) => withRoutingSettingsScope(next));
  // When the X Gateway is off, answer 404 immediately before any auth checks
  // so an inactive gateway leaks nothing about its existence.
  app.use(['/thruline/v1', '/thruline/v1beta'], (_req, res, next) => {
    if (!getConfigSnapshot().enabled) {
      res.status(404).json({ error: { message: 'Not found', type: 'not_found' } });
      return;
    }
    next();
  });
  // Public read-only status for a client key's own orchestrator flow runs & MCP approval continuations (ahead of user/profile gates).
  app.use('/v1/ai', requireCloudAiEntitlement('ai_platform'), runsPublicRouter);
  app.use('/v1/ai', requireCloudAiEntitlement('ai_platform'), mcpApprovalsPublicRouter);
  // Reject flow:<slug> calls made with non-client-profile keys (unified/personal) cleanly.
  app.use(['/v1', '/v1beta'], (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'POST') {
      next();
      return;
    }
    const token = extractInferenceToken(req);
    if (!token || token.startsWith(CLIENT_PROFILE_KEY_PREFIX)) {
      next();
      return;
    }
    const detected = detectWire(req);
    if (!detected) {
      next();
      return;
    }
    const model = extractRequestedModel(detected.wire, req).trim();
    if (!model.startsWith('flow:')) {
      next();
      return;
    }
    const auth = resolveAuth(token);
    if (!auth || auth.kind === 'profile') {
      next();
      return;
    }
    if (!isPillarEnabled('orchestrator')) {
      res.status(404).json({
        error: {
          message: 'Flow not found.',
          type: 'not_found_error',
          code: 'flow_not_found',
        },
      });
      return;
    }
    res.status(400).json({
      error: {
        message: 'Flows require a client profile key (sk-cp-...).',
        type: 'invalid_request_error',
        code: 'flow_requires_client_key',
      },
    });
  });
  // Rate-limiting and usage tracking gate for member personal API keys (/v1, /v1beta, /thruline/v1, /thruline/v1beta)
  app.use(['/v1', '/v1beta', '/thruline/v1', '/thruline/v1beta'], userInferenceGate);
  // Playground chats (unified key + the dashboard session) are attributed to the signed-in account.
  app.use('/v1', playgroundAttribution);
  app.use('/v1', customerAiSessionRoutingMiddleware);
  app.use('/v1', scenarioRoutingMiddleware);
  // Roll finished days of the request log into the long-term daily table, after an inference
  // response has gone out (a time check per request; the work itself at most once a day).
  app.use(['/v1', '/v1beta'], (_req, res, next) => { res.once('finish', () => { maybeRollUp(); maybeSendWeeklyReport(); }); next(); });
  // A web app's own view of the conversations kept for its key; ahead of the profile gate so reading or
  // erasing them costs no allowance.
  app.use('/v1/stored-conversations', storedConversationsRouter);
  // Visitor votes on replies, reported by the web app's backend with its client key (no allowance used).
  app.use('/v1/feedback', feedbackIngestRouter);
  // Same for client-profile (`sk-cp-…`) keys: attribution plus the profile's own RPM cap.
  app.use(['/v1', '/v1beta'], profileInferenceGate);
  // Safe preference metadata is usable by cache editors without granting
  // unrelated system-settings reads. The dedicated router enforces its gates.
  app.use('/api/cache/preferences', requireAuth, cachePreferencesRouter);

  // MiProxy dynamic webhook endpoint for automated proxy updates. It authenticates with its own
  // token, so it is mounted ahead of the session gate that covers the rest of /api/thruline.
  app.use(['/api/proxy-webhook', '/api/thruline/proxy-webhook'], proxyWebhookRouter);

  // Cached provider images (see playground-media.ts): a generated picture is
  // served from an unguessable capability id, because an <img> tag cannot send
  // the session token. Mounted before the /api/thruline gate for that reason.
  app.use(`/api/thruline${PLAYGROUND_MEDIA_PATH}`, xPlaygroundMediaRouter);

  // Granular route-level permission gates for upstream-mounted endpoints
  for (const gate of PERMISSION_GATES) installGate(app, gate);
  // After the gates, never before: every caller is still authorised; only the computed answer is shared.
  app.use('/api/analytics', analyticsMemo);
  app.use(['/api/keys', '/api/embeddings', '/api/media', '/api/decisions'], guardKeyAddition);
  // Usage and request cap per client profile; the manage_settings gate for this prefix is installed just above.
  app.use('/api/client-profiles', profileAnalyticsRouter, profileQuotaRouter, profileRestrictionsRouter, profileTestRouter, profileKeyRotationRouter, profileRequestsRouter, endUsersRouter, profileKnowledgeRouter, profileConversationsRouter, contentFilterRouter, quickAnswersRouter, profileFeedbackRouter, contextPolicyRouter);
  // Where usage alerts go; the /api/settings gate above covers it (view_settings / edit_settings).
  app.use('/api/settings/usage-alerts', usageAlertSettingsRouter);
  // The weekly usage report; same gate (view_settings / edit_settings, see permission-actions.ts).
  app.use('/api/settings/usage-report', usageReportSettingsRouter);
  // System default context budget policy; same gate (view_settings / edit_settings, see permission-actions.ts).
  app.use('/api/settings/context-policy', contextPolicySettingsRouter);
  // Default starter usage quota automatically assigned to newly created member accounts.
  app.use('/api/settings/starter-quota', starterQuotaSettingsRouter);
  // Two-way Telegram Ops Bot settings & live test endpoint.
  app.use('/api/settings/telegram-alerts', telegramAlertSettingsRouter);
  // Usage ranking of accounts and client keys; its view_usage gate is in PERMISSION_GATES.
  app.use('/api/usage', usageRouter);

  // Output-token savers (caveman/ponytail). The manage_settings gate above is
  // what makes a write need a settings permission; reads stay open so a
  // member-facing status view can show what is active.
  app.use('/api/savers', outputSaversRouter);
  app.use('/api/scenario-routing', scenarioRoutingRouter);

  // The /api/analytics gate above enforces auth + view_logs for this mount too.
  app.use('/api/analytics/provider-tiers', providerTiersRouter);
  // Route timings collected by custom/performance/metrics.ts (CUSTOM_PERF_METRICS=1).
  app.use('/api/analytics', performanceRouter);

  // X Gateway (9Router integration): admin-only OpenAI-compatible surface at /thruline/v1.
  // Mounted after the personal-key gate so auth is already resolved.
  app.use('/thruline/v1', xGatewayRouter);
  // Google Gemini Native API Emulation (/v1beta/models/*:generateContent, :streamGenerateContent)
  app.use('/v1beta', geminiRouter);
  app.use('/thruline/v1beta', geminiRouter);
  // Ollama Native API Emulation (/thruline/api/tags, /thruline/api/version, /thruline/api/show)
  app.use('/thruline', xGatewayOllamaRouter);
  // Account logins manage shared credentials with the router's granular key permissions.
  app.use('/api/thruline-accounts', providerAccountsRouter);
  app.use('/api/thruline-accounts', autoPingRouter);
  // Real-time terminal log stream for console logs
  app.use('/api/translator', consoleStreamRouter);
  // Gateway switch and default savers. The manage_x_gateway gate above maps each
  // path to its leaf (edit_x_settings for writes, use_x_gateway for reads).
  app.use('/api/thruline', xGatewayConsoleRouter);
  // Public skills server for AI coding agents (Claude, Cursor, Codex, OpenCode, Cline)
  app.use(['/thruline-skills', '/x-skills'], xSkillsPublicRouter);

  // Custom fork routes with their dedicated permission gates
  app.use('/api/auth/sso', ssoPublicRouter);
  app.use('/api/auth', externalAuthRouter, customAuthRouter);
  app.use('/api/invites', requireAuth, requireActionPermission('manage_invites'), invitesRouter);
  app.use('/api/audit', requireAuth, requireActionPermission('view_logs'), auditLogRouter);
  // Database size, log row counts and the retention knobs in effect — the
  // read side of services/request-retention.ts, which otherwise runs unobserved.
  app.use('/api/maintenance', requireAuth, requireActionPermission('manage_settings'), maintenanceRouter);
  app.use('/api/admin/guest-access', requireAuth, requireActionPermission('manage_users'), guestAccessAdminRouter);
  app.use('/api/admin/users', requireAuth, requireActionPermission('manage_users'), adminUsersRouter, adminUserAnalyticsRouter, adminUserQuotaRouter, adminUserRequestsRouter);
  app.use('/api/admin/registration-requests', requireAuth, requireActionPermission('manage_requests'), adminRegistrationRequestsRouter);
  app.use('/api/ai-entitlement', aiEntitlementRouter);
  app.use('/api/admin/tenant-memberships', requireAuth, requireCloudAiEntitlement('tenant_portal'), adminTenantMembershipsRouter);
  app.use('/api/tenant-portal', requireAuth, requireCloudAiEntitlement('tenant_portal'), tenantPortalRouter);
  app.use('/api/support-setup-copilot', requireAuth, requireCloudAiEntitlement('support_copilot'), supportSetupCopilotRouter);
  app.use('/api/user/ai-hub', requireAuth, requireCloudAiEntitlement('customer_ai'), customerAiUserRouter);
  app.use('/api/user', requireAuth, userKeysRouter, userNotificationsRouter, selfAnalyticsRouter, selfQuotaRouter, selfRequestsRouter);

  // AI Platform admin API — mounted after auth/permission gates (gate is in PERMISSION_GATES above).
  // Implementation routers (flags, overview, etc.) will be added in later tasks.
  app.use('/api/ai-platform', requireAuth, requireActionPermission('manage_ai_platform'), requireCloudAiEntitlement('ai_platform'), aiPlatformRouter);

  // Start background cloud entitlement lease sync (off in tests unless explicitly ticked).
  startCloudEntitlementBackgroundSync();
  // Start background semantic retrieval indexing worker (unref'd timer; idempotent).
  startIndexWorker();
  // Start background orchestrator flow scheduler (off in tests unless explicitly ticked).
  startFlowScheduler();
  // Start lightweight Telegram interactive approval poller (off in tests unless explicitly ticked).
  startTelegramBotPoller();
  app.use('/api/quota-vouchers', quotaVouchersRouter);
  app.use('/api/public', publicStatusRouter);
}
