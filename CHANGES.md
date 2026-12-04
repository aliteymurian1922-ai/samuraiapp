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

## Verification limitation

Dependency installation could not finish in the isolated execution environment because outbound package installation timed out. Run the following after cloning/pushing on a machine with npm registry access:

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run build
```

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


## Recent changes (team invitations and workspace updates)

- Added the `/app/settings` profile page and an email-configuration status endpoint.
- Scoped AI conversations and chat requests to the active workspace, with rate limiting and idempotency support.
- Added team invitation tokens, invitation acceptance, and the `20261202_team_invitations.sql` migration.
- Added user-management updates for inviting members and sending invitation email through Resend when configured.

### Database deployment notes

- `20261202_auto_scheduling.sql` has already been applied to the current Production database; verify schema state before considering any re-run.
- Apply `20261202_team_invitations.sql` to Preview/staging first and validate it before any Production migration.
- Do not use `drizzle-kit push` or automatic schema changes on Production. Production deployment requires an approved, recoverable database backup and Product owner approval.
