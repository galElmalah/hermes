import { Hono } from 'hono';
import type { AppEnv } from './env';
import { isDemo } from './env';
import { errorResponse } from './lib/http';
import { requireAuth } from './middleware/auth';
import { runScheduled } from './cron';
import { authRoutes } from './routes/auth';
import { calendarRoutes } from './routes/calendar';
import { workoutsRoutes } from './routes/workouts';
import { templatesRoutes } from './routes/templates';
import { furnitureRoutes } from './routes/furniture';
import { activitiesRoutes } from './routes/activities';
import { trendsRoutes } from './routes/trends';
import { weeksRoutes } from './routes/weeks';
import { todayRoutes } from './routes/today';
import { journalRoutes } from './routes/journal';
import { searchRoutes } from './routes/search';
import { settingsRoutes } from './routes/settings';
import { dataRoutes } from './routes/data';
import { garminRoutes } from './routes/garmin';
import { demoRoutes } from './routes/demo';
import { devicesRoutes } from './routes/devices';
import { mobileRoutes } from './routes/mobile';
import { weightRoutes } from './routes/weight';
import { gearRoutes } from './routes/gear';
import { nutritionRoutes } from './routes/nutrition';
// ── MCP server for AI agents (worker/mcp, docs/MCP.md) ──
import { createMcpApp, isMcpRequest } from './mcp';
// ── OAuth 2.1 for MCP clients: discovery, registration, consent, token (worker/oauth) ──
import { isOAuthRequest, oauthApp } from './oauth';

const app = new Hono<AppEnv>().basePath('/api');

app.onError((err, c) => errorResponse(c, err));
app.notFound((c) => c.json({ error: { code: 'not_found', message: 'No such endpoint' } }, 404));
app.use('*', requireAuth);

// Every module defines full paths (e.g. '/workouts/:id') and is mounted at the API root so the
// chained type below carries the whole surface to the SPA's typed client (hc<AppType>).
const routes = app
  .get('/health', (c) => c.json({ ok: true, demo: isDemo(c.env) }))
  .route('/', authRoutes)
  .route('/', calendarRoutes)
  .route('/', workoutsRoutes)
  .route('/', templatesRoutes)
  .route('/', furnitureRoutes)
  .route('/', activitiesRoutes)
  .route('/', trendsRoutes)
  .route('/', weeksRoutes)
  .route('/', todayRoutes)
  .route('/', journalRoutes)
  .route('/', searchRoutes)
  .route('/', settingsRoutes)
  .route('/', dataRoutes)
  .route('/', garminRoutes)
  .route('/', demoRoutes)
  .route('/', devicesRoutes)
  .route('/', mobileRoutes)
  .route('/', weightRoutes)
  .route('/', gearRoutes)
  .route('/', nutritionRoutes);

export type AppType = typeof routes;

// ── MCP: `/mcp` is served next to the API; its tools call the API app in-process ──
const mcp = createMcpApp(app.fetch);

export default {
  fetch: (req, env, ctx) =>
    isMcpRequest(req) ? mcp.fetch(req, env, ctx) : isOAuthRequest(req) ? oauthApp.fetch(req, env, ctx) : app.fetch(req, env, ctx),
  scheduled: runScheduled,
} satisfies ExportedHandler<Env>;
