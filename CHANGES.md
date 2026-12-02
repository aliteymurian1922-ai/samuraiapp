# Samurai stabilization changes

- Added production-safe `.gitignore` and removed TypeScript build cache from source.
- Replaced SVG favicon with raster PNG and updated Next.js metadata.
- Split auth cookie constants out of the DB-backed session module so Edge middleware no longer imports Node/DB/server-only code.
- Password reset now invalidates all active sessions for the user.
- Forgot-password API no longer exposes reset URLs in production.
- Replaced hard-coded `drizzle.config.json` with environment-driven `drizzle.config.ts`.
- Added database scripts, test scripts, Node engine requirement, and explicit `server-only` dependency.
- Added Vitest coverage for permissions, project risk scoring, and workload classification.
- Added project README with local setup and quality-control commands.

## Recent changes (this session)

- **Settings page (`/app/settings`)**: User profile management (name, language, timezone, avatar color) connected to existing menu links. PATCH `/api/auth/me` for updates, GET `/api/settings/email-status` for checking transactional email configuration. RTL-compatible, mobile-responsive.
- **AI conversation workspace scoping**: Added `workspaceId` check to AI conversation `[id]` route and chat route so users can only access conversations within their active Workspace.
- **Team invitations**: New `invitation_tokens` table with hashed tokens, 7-day expiry, revocation support. `POST /api/members` now creates invitations (sends email via Resend if configured). `POST /api/invitations/[token]/accept` accepts invitations — existing users added directly, new users mark invitation for later claim. No account enumeration through API.
- **AI rate limiting**: Per-IP and per-user rate limits on AI chat (`/api/ai/chat`) and action execution (`/api/ai/actions/execute`).
- **AI idempotency**: `Idempotency-Key` header support on action execution endpoint for client-side deduplication.
- **Migrations**: `migrations/20261202_team_invitations.sql` (idempotent, safe to re-run).
- **Scheduling engine** (previous session): Timezone-aware auto-scheduling, working calendar, 6 API routes, `/app/scheduling` UI, calendar and task-drawer integration.

## Verification

Run the following after cloning/pushing on a machine with npm registry access:

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run build
```

## Missing configuration for Production

The following environment variables must be set in Vercel (or production) for full functionality:

| Variable | Purpose | Required for |
|---|---|---|
| `RESEND_API_KEY` | Transactional email (Resend) | Password reset, team invitations |
| `EMAIL_FROM` | Verified sender email address | Password reset, team invitations |
| `APP_URL` | Canonical public URL for email links | Password reset, team invitations |
| `OPENAI_API_KEY` | Samurai AI provider | AI chat and action proposals |
| `BLOB_READ_WRITE_TOKEN` | File attachments storage | File uploads (future) |

Without `RESEND_API_KEY` + `EMAIL_FROM`, password reset and invitations work in development (reset URL shown in API response) but are disabled in production (tokens revoked if email not delivered).

Without `OPENAI_API_KEY`, Samurai AI returns a "provider not configured" error; all other app features work normally.

## Phase 4 — advanced auto-scheduling

- Added a pure scheduling engine (`src/lib/scheduling/engine.ts`) that orders ready tasks topologically, respects dependencies, start dates, working windows, meetings and pinned tasks, derives daily/weekly caps from each member's weekly capacity, optionally auto-assigns unassigned tasks, and reports warnings plus per-member utilization.
- Added a working calendar (`src/lib/scheduling/calendar.ts`, `timezone.ts`) with timezone-aware working days/windows, holidays, default task duration and horizon; default calendar is Asia/Tehran, Saturday–Wednesday full days, Thursday half day, Friday off.
- Added scheduling tables (`workspace_scheduling_settings`, `schedule_runs`, `schedule_run_items`) and task columns (`scheduled_start`, `scheduled_end`, `schedule_pinned`). Apply with `migrations/20261202_auto_scheduling.sql` (idempotent) or `npm run db:push`.
- Added `schedule.view` / `schedule.manage` permissions (viewers can read, managers and above can create, apply, revert and discard).
- Added API routes under `/api/scheduling` for settings, proposal creation, run listing/detail, apply, revert and discard. Proposals only touch open tasks, never change anything until applied, and apply/revert skip tasks whose schedule changed in the meantime.
- Added the `/app/scheduling` page (proposal builder, timeline, member load, task details, run history), a working-calendar settings dialog, scheduled slots on the calendar page, and pin/clear controls in the task drawer.
- Added Vitest coverage for the calendar, engine, validation schemas and scheduling permissions.

### Local verification

`npm run typecheck`, `npm run lint`, `npm test` and `npm run build` all pass locally. The database migration has not been applied to any database yet.

