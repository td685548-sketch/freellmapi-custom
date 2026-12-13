import { Router } from 'express';
import { performanceSnapshot } from './metrics.js';

/**
 * GET /api/analytics/performance — the numbers `metrics.ts` already collects.
 *
 * The middleware only records when CUSTOM_PERF_METRICS=1, so an install without
 * the flag has no collector to report; say that instead of returning an empty
 * report that reads like "idle". Mounted behind the existing /api/analytics
 * gate in custom/register.ts, so the caller is authenticated and holds
 * view_logs/view_analytics before this reads anything.
 */
export const performanceRouter = Router();

performanceRouter.get('/performance', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const snapshot = performanceSnapshot();
  res.json(snapshot ? { enabled: true, ...snapshot } : { enabled: false });
});
