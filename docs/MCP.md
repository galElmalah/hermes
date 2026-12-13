# MCP server (AI agents)

Hermes exposes a remote [Model Context Protocol](https://modelcontextprotocol.io) server so AI
agents (Claude Code, Claude desktop, Codex, any MCP client) can read the athlete's training and
manage the plan. It runs inside the same Worker as the app; there are no extra bindings or services.

| | |
|---|---|
| Endpoint | `https://<your-worker>/mcp` (e.g. `https://hermes.yourname.workers.dev/mcp`) |
| Transport | Streamable HTTP, stateless: `POST` only (`GET`/`DELETE` → `405`), no `Mcp-Session-Id` |
| Protocol | MCP **2026-07-28**, plus 2025-era clients (`initialize` handshake: 2025-11-25, 2025-06-18, 2025-03-26) |
| Auth | `Authorization: Bearer cad_…`, a revocable device token valid 30 days, obtained through **OAuth 2.1** (approve with your passphrase) or pasted from Settings → Agents |
| Code | `apps/web/worker/mcp/` (official SDK `@modelcontextprotocol/server`, loaded lazily on the first `/mcp` request) |

## Connecting

Two ways, both ending in the same kind of credential: a device token (`cad_…`) that lasts **30 days
from the moment you typed your passphrase**, shows up in Settings → Agents,
and can be revoked there at once (within 30 s on other Worker isolates). Changing the passphrase
revokes every token. After 30 days the client gets a `401` and has to be approved again — there is no
refresh token and no sliding renewal, by design.

### With OAuth (just the URL)

Clients that support MCP authorization (Claude on the web/desktop/mobile as a custom connector,
Claude Code, Codex, MCP Inspector …) only need the endpoint URL. On first use they get a `401`,
discover Hermes' authorization server, register themselves and open a Hermes page in the browser:
**Connect "<client>" to Hermes**, showing the client's name and the address it returns to. Enter your
passphrase and choose **Allow access**. The client is connected for 30 days and appears in Settings →
Agents under its own name.

- **Claude (claude.ai / desktop)**: Settings → Connectors → Add custom connector → URL
  `https://<your-worker>/mcp` → Connect.
- **Claude Code**: `claude mcp add --transport http hermes https://<your-worker>/mcp`, then run
  `/mcp` in a session and pick "Authenticate" for hermes.
- **Codex**: `codex mcp add hermes --url https://<your-worker>/mcp`, then `codex mcp login hermes`.

The consent page is rate-limited together with the web login (5 wrong passphrases → growing lockout,
shared with `POST /api/auth/login` and `POST /api/auth/devices`).

### With a pasted token

Settings → Agents → **Connect an agent**: give the agent a name (e.g. "Claude Code"), confirm
with your passphrase, then **Create agent token**. The token is shown **once**, with copy buttons
and ready-to-paste setup snippets for this server's address. The agent then appears in the Agents
table with a short token fingerprint, how it connected, a "Last used" time and when it expires.

Under the hood this is `POST /api/auth/devices { passphrase, name, platform: "agent" }`
(`docs/MOBILE_API.md` §1), so you can also mint one from a script.

A device token (pasted or from OAuth) is a full-access credential for this single-user app: the same
token also works against the JSON API (`/api/*`). Give each agent its own and revoke the ones you stop
using.

## Client setup with a pasted token

**Claude Code** (from its MCP docs: `claude mcp add --transport http <name> <url> --header …`):

```bash
claude mcp add --transport http hermes https://hermes.yourname.workers.dev/mcp \
  --header "Authorization: Bearer cad_…"
# --scope local (default, this project only) | project (.mcp.json) | user (all projects)
claude mcp list                  # shows ✔ Connected
claude mcp remove hermes         # undo
```

To keep the token out of a shared `.mcp.json`, reference an environment variable instead:

```json
{
  "mcpServers": {
    "hermes": {
      "type": "http",
      "url": "https://hermes.yourname.workers.dev/mcp",
      "headers": { "Authorization": "Bearer ${HERMES_MCP_TOKEN}" }
    }
  }
}
```

**Other clients**: any MCP client that supports remote Streamable HTTP servers with a custom
header. The JSON above is the common `mcpServers` shape (`type: "http"`, `url`, `headers`). Clients
that only offer OAuth use the flow above.

**MCP Inspector** (handy for debugging):

```bash
npx @modelcontextprotocol/inspector --cli --transport http --server-url https://…/mcp \
  --header "Authorization: Bearer cad_…" --method tools/list
npx @modelcontextprotocol/inspector --cli --transport http --server-url https://…/mcp \
  --header "Authorization: Bearer cad_…" --method tools/call --tool-name get_today
# add --protocol-era modern to use 2026-07-28 instead of the initialize handshake
```

## Errors

| Situation | Response |
|---|---|
| No `Authorization: Bearer …` header (cookies are not accepted) | `401`, `WWW-Authenticate: Bearer realm="hermes", resource_metadata="https://…/.well-known/oauth-protected-resource/mcp"` |
| Unknown / revoked / expired / malformed token | `401`, same challenge plus `error="invalid_token", error_description=…` (OAuth clients re-authorize) |
| `Origin` header from another host (DNS-rebinding defence) | `403` |
| Protocol problems (unsupported version, bad headers, unknown method) | handled by the SDK per spec (`400` / `404` with JSON-RPC errors) |
| Invalid tool arguments (wrong date format, unknown sport, range too long…) | tool result with `isError: true` and a message naming the field |
| API errors inside a tool (not found, Garmin not connected…) | tool result with `isError: true`, text `code: message` |

## Conventions for tool data

- Dates are `YYYY-MM-DD` **in the athlete's time zone** (`get_athlete_context.profile.timezone`);
  "today" comes from there. Times are local `HH:MM`.
- Always metric, unit in the field name: `…Sec`, `…M`, `…Mps`, `…W`, `…Bpm`, `…Kg`; paces also as
  strings (`"4:05/km"`, `"1:45/100m"`, `"1:52/500m"`). `unitsPreference` is informational.
- Outputs are compact JSON; absent values are omitted. Per-second streams are only returned by
  `get_activity` on request, downsampled to ≤ 1000 points.
- Planned workouts use the app's workout text syntax (`packages/core/src/workout/text.ts`); the
  `create_workout` description carries a summary and examples, e.g.
  `"- wu 15m 55-65%\n3x\n  - 10m 95-100%\n  - r 5m 55%\n- cd 10m 50%"`.
- Every tool goes through the JSON API in-process with the caller's token, so it behaves exactly
  like the web app (validation, compliance, re-pairing, Garmin re-push, background recomputes).

## Tools

Annotations: **R** = `readOnlyHint`; **D** = `destructiveHint` (overwrites or deletes); **W** =
writes but not destructive; **O** = `openWorldHint` (talks to Garmin or a food database).

Code: `worker/mcp/tools.ts` (core tools), `worker/mcp/tools-parity.ts` (parity with the apps),
`worker/mcp/nutrition.ts` (food diary). `apps/web/test/n-mcp-parity.test.ts` enumerates every REST
route and fails when one has neither a tool nor a documented exclusion.

### Context, today and trends

| Tool | | What it does |
|---|---|---|
| `get_athlete_context` | R | Start here: goals, body-weight goal, profile, units, timezone, today, thresholds + HR/power/pace zones per sport, upcoming events, fitness/fatigue/form, this week, a one-line `weekProgress` summary (week so far vs the same point last week), nutrition headline, Garmin status and last sync |
| `set_athlete_goals` | W | Record / replace the athlete's overall training goals (Markdown) |
| `update_profile` | W | Name, sex, birth year, units preference, week start, timezone, Garmin auto-push |
| `get_today` | R | Today's workouts and activities, readiness (heuristic), wellness, form, week totals, next event / A-race, day note, markers |
| `get_week_progress` | R | This week so far vs last week up to the same weekday and time of day: totals (distance, moving time, elevation, load, sessions) for current / previousToDate / previousFull, % change, per-day series, open planned work, per sport; optional `at` (ISO date-time). Same data as `GET /api/weeks/progress` (`docs/MOBILE_API.md` §5) plus a one-line `summary` |
| `get_fitness_trend` | R | Daily load, fitness, fatigue, form, form %, zone, ramp; projection from the plan; weekly sampling for long ranges |
| `get_weekly_summary` | R | Per week: planned vs done time/load/distance, per sport, compliance, intensity split, form, WoW change, `vsLastWeek` (projected vs last week) |
| `get_week_review` | R | The full review of one week (any date in it): totals vs the previous week, every day, key sessions, highlights / new bests, wellness, events, note, next-week preview |
| `compare_periods` | R | Totals (overall and per sport) of two periods with the relative change; presets `week` (this week so far vs all of last week — use `get_week_progress` for the same-point comparison), `4w`, `ytd`, or explicit ranges |
| `get_sport_trend` | R | Week-by-week development of one sport: sessions, time, distance, load, elevation, efficiency, decoupling, output at a reference HR |
| `get_intensity_distribution` | R | Easy / moderate / hard time per week and in total, distribution model, time in zones per sport |
| `get_consistency` | R | Active days, day and week streaks, days since the last rest day, optional per-day list |
| `get_bests` | R | Personal bests per range for one sport: best efforts by distance, power / speed / HR peak curves, threshold hints |
| `get_wellness` | R | HRV + baseline, resting HR, sleep, body battery, weight, check-in, readiness (≤ 120 days) |
| `set_wellness` | W | Subjective check-in for a day (feel, soreness, note; null clears a field) |
| `get_weight` | R | Weight readings + smoothed trend, 7/28-day change, kg/week rate, goal progress (≤ 730 days) |
| `log_weight` | W | Log (or clear) a day's weight in kg; keeps the weight threshold in step (≥ 0.5 kg moves) |
| `set_weight_goal` | W | Target kg + optional date (progress from the current trend), or `clear` |
| `search_journal` | R | Day notes, week notes, pre-workout and post-activity notes, newest first; text / type filters, cursor |

### Calendar and planned workouts

| Tool | | What it does |
|---|---|---|
| `get_calendar` | R | `from`/`to` (≤ 92 days): per-day planned workouts (with compliance), activities, notes, markers; events, phases, week summaries |
| `get_workout` | R | One planned workout incl. steps as workout text (raw JSON on request) and execution analysis when paired |
| `preview_workout` | R | Parse and estimate a workout (text, structure or plain duration/distance) without saving it |
| `create_workout` | W | From workout `text`, raw `structure`, a `templateId`, or an unstructured duration/distance |
| `update_workout` | D | Patch fields / replace steps; `null` clears optional fields; `scope: following` for series |
| `move_workout` | W | New date (and time); `scope: following` shifts the rest of the series |
| `skip_workout` | W | Skip with a reason (counts as excused) or `unskip` |
| `delete_workout` | D | Permanent delete (also removes it from Garmin) |
| `delete_workouts` | D | Permanently delete several planned workouts at once |
| `duplicate_workout` | W | Copy a workout to one or more other dates |
| `repeat_workout` | W | Turn a workout into a weekly series (2–52 weeks, weekdays, progression %) |
| `copy_week` | W | Copy a whole week's plan into another week, optionally scaled |
| `shift_plan` | D | Move every unpaired workout on/after a date by N days (optionally events too) |
| `pair_workout` | W | Link a planned workout to the activity that fulfilled it, or unlink (`activityId: null`) |
| `push_workout_to_watch` | W, O | Send one workout to Garmin; clear error when Garmin is not connected or only read access (Personal API key) is configured |
| `remove_workout_from_watch` | D, O | Take a workout off Garmin Connect / the watch, keeping it in Hermes |
| `set_day_note` | D | Replace a day's note (`""` deletes it) |
| `set_week_note` | D | Replace a week's note (opening / review, Markdown) and optional week targets |
| `list_day_markers` / `set_day_marker` / `delete_day_marker` | R / W / D | Sick, injured, travel, vacation, rest, altitude spans |
| `list_events` / `get_event` | R / R | Races and milestones; `get_event` adds days until, phase, goal pace, form on the day, result vs goal |
| `create_event` / `update_event` / `delete_event` | W / D / D | Priority A/B/C, distance m, goal, location |
| `create_phase` / `update_phase` / `delete_phase` | W / D / D | Training periods (base, build, peak, taper, race, recovery, transition) over whole weeks |

### Library

| Tool | | What it does |
|---|---|---|
| `list_templates` | R | Library templates (sport / intensity / text filter) with steps as text |
| `get_template` | R | One template with planned totals for the current thresholds and its steps as text |
| `create_template` / `update_template` / `delete_template` | W / D / D | Library CRUD (text or structure; `null` clears optional fields) |
| `save_workout_as_template` | W | Save a planned workout into the library |
| `schedule_template` | W | Put a template on up to 60 dates in one call |
| `install_starter_templates` | W | Re-install the starter library (idempotent) |

### Activities and gear

| Tool | | What it does |
|---|---|---|
| `list_activities` | R | Filtered, newest first, cursor-paginated, with totals |
| `get_activity` | R | Summary, plan vs actual (planned workout, compliance, step-by-step `execution`), laps, zones, optional peaks and downsampled streams |
| `get_activity_segment` | R | Stats for a time window of a recording (duration, distance, HR, power, pace, cadence, elevation) |
| `log_activity` | W | Record a session done without the watch |
| `update_activity` | D | RPE, feel, note, title, sport / sub-sport, key flag, intensity, manual load, tags |
| `delete_activity` | D | Delete a completed activity; `restore: true` with the same id brings it back |
| `list_gear` | R | Shoes, bikes and other kit with mileage, wear state, defaults |
| `create_gear` / `update_gear` / `delete_gear` | W / D / D | Gear CRUD, defaults per sport, retire / un-retire |
| `backfill_gear` | W | Link a gear item to past activities of its default sports |
| `set_activity_gear` | W | Attach / detach a gear item on one activity |

### Thresholds and Garmin

| Tool | | What it does |
|---|---|---|
| `get_thresholds` | R | Current thresholds + zones per sport and the dated history |
| `set_threshold` | W | FTP, run threshold (pace `"m:ss"`/km or m/s), swim CSS, row, LTHR, HR max/rest, weight; dated |
| `delete_threshold` | D | Delete one dated threshold entry (metrics recompute) |
| `get_threshold_suggestions` | R | Thresholds estimated from the last 90 days, each with its basis vs the current value |
| `sync_now` | W, O | Run a Garmin sync now (activities, wellness, thresholds, push pending workouts) |
| `get_sync_log` | R | Recent Garmin sync log entries (status, summary, error detail) |

### Nutrition (contract: `docs/NUTRITION.md` §6)

| Tool | | What it does |
|---|---|---|
| `search_foods` | R, O | Stored foods first (with last portion), then USDA FoodData Central, then Open Food Facts |
| `lookup_barcode` | R, O | Food by barcode (custom → OFF → USDA branded); `not_found` when every source says unknown, `upstream_unavailable` (try again) when a source failed |
| `get_food` | R, O | One food with every nutrient, servings and the units `log_food` accepts |
| `get_recent_foods` | R | Recently / frequently logged foods with their last portion and meal |
| `list_custom_foods` | R | The athlete's own foods, optional text filter |
| `create_custom_food` | W | A food not in the databases (per serving or per 100 g) |
| `update_custom_food` | D | Change a custom food; omitted fields stay, `brand` / `barcode` `null` clears them |
| `delete_custom_food` | D | Delete a custom food (diary entries keep their snapshot) |
| `log_food` | W | Log several diary items in one call (food + quantity/unit, or quick nutrients); agent entries are flagged for review |
| `update_food_entry` | D | Edit one diary entry (portion, meal, date, time, note; quick-add nutrients) |
| `delete_food_entries` | D | Delete entries / a meal / a day; returns `restore` |
| `restore_food_entries` | W | Undo a delete with that `restore` payload |
| `move_food_entries` / `copy_food_entries` | W / W | Move or copy entries, a meal or a whole day |
| `review_food_entries` | W | Mark entries (or a day) reviewed / unreviewed |
| `get_nutrition_day` | R | Day diary vs targets (remaining, exercise, water, unreviewed, complete mark) |
| `get_nutrition_trend` | R | Averages, adherence, energy balance vs the weight trend, observed maintenance |
| `set_nutrition_day_complete` | W | Mark a day complete / knowingly incomplete / unset |
| `get_nutrition_targets` / `set_nutrition_targets` / `clear_nutrition_targets` | R / D / D | Dated kcal/macro/water targets (manual or maintenance − deficit) |
| `list_meals` / `create_meal` / `update_meal` / `delete_meal` / `log_meal` | R / W / D / D / W | Saved meals & recipes |
| `log_water` / `delete_water_log` | W / D | Water (ml, glasses or day total) |

## OAuth details

Hermes is its own authorization server; everything lives in `apps/web/worker/oauth/` (no extra
bindings, D1 only). Spec: MCP authorization (draft as of 2026-11), OAuth 2.1.

| | |
|---|---|
| Protected resource metadata (RFC 9728) | `GET /.well-known/oauth-protected-resource/mcp` and `GET /.well-known/oauth-protected-resource` → `{ resource: "<origin>/mcp", authorization_servers: ["<origin>"], bearer_methods_supported: ["header"] }`; no scopes |
| Authorization server metadata (RFC 8414) | `GET /.well-known/oauth-authorization-server` (issuer = origin). Other `/.well-known/oauth-*` paths → JSON `404`; `openid-configuration` is not served |
| Registration (RFC 7591) | `POST /oauth/register` — open. Public clients (`token_endpoint_auth_method: "none"`, the default); `client_secret_post` / `client_secret_basic` also accepted. `redirect_uris`: 1–10, `https`, `http` only for loopback (`localhost`, `127.0.0.1`, `[::1]`), or an app's private-use scheme; no fragments. Nothing is stored: the `client_id` is HMAC-signed (key derived from `SESSION_SECRET`) and carries the name and redirect URIs; a confidential client's secret is an HMAC of its `client_id`. Rotating `SESSION_SECRET` invalidates registrations, so clients have to be re-added (they also lose their sessions). Client ID Metadata Documents are not supported (not advertised); clients fall back to registration |
| Authorize | `GET /oauth/authorize` — `response_type=code`, PKCE `code_challenge` + `code_challenge_method=S256` mandatory, `redirect_uri` required and matched exactly against the registration (loopback `http` may use any port, RFC 8252 §7.3), `state` returned verbatim, `resource` (RFC 8707) must be `<origin>/mcp` (or the bare origin). An unknown client or redirect URI shows an error page and never redirects; other problems redirect back with `error`. `scope` is ignored |
| Consent | Server-rendered page; approving needs the passphrase (same verification and throttle as login; a session cookie is not enough). The form carries a signed 10-minute copy of the validated request, a foreign `Origin` is refused, and the page cannot be framed. **Cancel** → `error=access_denied`. Responses carry `iss` (RFC 9207) |
| Code | 32 random bytes, 5-minute lifetime, single use; only its SHA-256 is stored (`oauth_codes`). Exchanging a code twice revokes the token issued for it |
| Token | `POST /oauth/token` (form or JSON), `grant_type=authorization_code` only, `code_verifier` + `redirect_uri` + `client_id` required → `{ access_token: "cad_…", token_type: "Bearer", expires_in }`, `Cache-Control: no-store`. The token is a device row (`platform: "agent"`, name = client name) whose expiry is 30 days after the passphrase entry |
| No refresh tokens | The access token already lasts the full 30 days one passphrase entry allows, so a refresh token could not extend anything. Clients handle a missing `refresh_token` by re-running the flow on the `401` after expiry |
| Revocation | Settings → Agents → Revoke (or `DELETE /api/auth/devices/:id`). A passphrase change deletes every device and every pending code |
| CORS | `Access-Control-Allow-Origin: *` (no credentials) on the metadata, registration and token endpoints for browser-based clients; never on `/api` or the consent page |

## Limits and notes

- Stateless: each POST is served by a fresh server instance; nothing is kept between requests.
  `subscriptions/listen` (2026-07-28) is accepted but never emits change events (the tool list is
  static); the stream only carries keep-alive comments until the client closes it.
- No resources or prompts, only tools. No OAuth scopes: a connected client has full access.
- Range caps: calendar 92 days, wellness 120 days, weekly summaries 52 weeks, fitness trend ~3 years,
  activity list 100 per page, streams 1000 points.
- Undo through MCP exists only where a tool offers it: `delete_activity` with `restore: true` (same
  id) and `restore_food_entries` (with the `restore` payload of `delete_food_entries`). Everything else
  is permanent — `delete_workout(s)`, `delete_event`, `delete_template`, `delete_gear`, `delete_phase`,
  `delete_threshold`, `delete_custom_food`, `delete_meal` (the web app's undo toast does not apply).
  Prefer `skip_workout` for sessions that were not done, and retiring gear over deleting it.
- The execution analysis (plan vs actual per step) is passed through from the API's `execution`
  field (`docs/MOBILE_API.md` §4); `worker/mcp/execution.ts` compacts it, and tools omit it when the
  API does not return one.
- The SDK chunk (≈ 600 KB unminified, ≈ 146 KB gzip) is a separate module loaded on the first
  `/mcp` request, so it does not slow the JSON API's start-up.
