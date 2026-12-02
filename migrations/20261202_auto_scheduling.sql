-- SAMURAI · Auto-scheduling (Phase 4)
--
-- Adds the scheduling columns on tasks and the scheduling tables.
-- This is the SQL equivalent of `npm run db:push` for these changes only.
-- Every statement is idempotent, so the file is safe to run more than once.
--
-- Usage (psql):
--   psql "$DATABASE_URL" -f migrations/20261202_auto_scheduling.sql

ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "scheduled_start" timestamp with time zone;
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "scheduled_end" timestamp with time zone;
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "schedule_pinned" boolean DEFAULT false NOT NULL;

CREATE TABLE IF NOT EXISTS "workspace_scheduling_settings" (
  "workspace_id" uuid PRIMARY KEY NOT NULL,
  "timezone" varchar(60) DEFAULT 'Asia/Tehran' NOT NULL,
  "working_days" jsonb NOT NULL,
  "holidays" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "default_task_minutes" integer DEFAULT 60 NOT NULL,
  "auto_assign" boolean DEFAULT false NOT NULL,
  "allow_overtime" boolean DEFAULT false NOT NULL,
  "horizon_days" integer DEFAULT 120 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "schedule_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "project_id" uuid,
  "created_by" uuid,
  "status" varchar(20) DEFAULT 'proposed' NOT NULL,
  "options" jsonb NOT NULL,
  "summary" jsonb NOT NULL,
  "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "applied_at" timestamp with time zone,
  "reverted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "schedule_run_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL,
  "task_id" uuid NOT NULL,
  "task_title" varchar(220) NOT NULL,
  "status" varchar(20) NOT NULL,
  "previous_start" timestamp with time zone,
  "previous_end" timestamp with time zone,
  "previous_assignee_id" uuid,
  "scheduled_start" timestamp with time zone,
  "scheduled_end" timestamp with time zone,
  "assignee_id" uuid,
  "auto_assigned" boolean DEFAULT false NOT NULL,
  "duration_minutes" integer DEFAULT 0 NOT NULL,
  "deadline" timestamp with time zone,
  "late_by_minutes" integer DEFAULT 0 NOT NULL,
  "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reason" varchar(120),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

DO $$
BEGIN
  ALTER TABLE "workspace_scheduling_settings"
    ADD CONSTRAINT "workspace_scheduling_settings_workspace_id_workspaces_id_fk"
    FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "schedule_runs"
    ADD CONSTRAINT "schedule_runs_workspace_id_workspaces_id_fk"
    FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "schedule_runs"
    ADD CONSTRAINT "schedule_runs_project_id_projects_id_fk"
    FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "schedule_runs"
    ADD CONSTRAINT "schedule_runs_created_by_users_id_fk"
    FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "schedule_run_items"
    ADD CONSTRAINT "schedule_run_items_run_id_schedule_runs_id_fk"
    FOREIGN KEY ("run_id") REFERENCES "public"."schedule_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "schedule_run_items"
    ADD CONSTRAINT "schedule_run_items_task_id_tasks_id_fk"
    FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "schedule_run_items"
    ADD CONSTRAINT "schedule_run_items_previous_assignee_id_users_id_fk"
    FOREIGN KEY ("previous_assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "schedule_run_items"
    ADD CONSTRAINT "schedule_run_items_assignee_id_users_id_fk"
    FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "tasks_scheduled_start_idx" ON "tasks" USING btree ("workspace_id", "scheduled_start");
CREATE INDEX IF NOT EXISTS "schedule_runs_workspace_idx" ON "schedule_runs" USING btree ("workspace_id", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "schedule_run_items_run_task_idx" ON "schedule_run_items" USING btree ("run_id", "task_id");
CREATE INDEX IF NOT EXISTS "schedule_run_items_task_idx" ON "schedule_run_items" USING btree ("task_id");
