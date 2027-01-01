CREATE TABLE "scheduler"."x_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_udid" text NOT NULL,
	"expected_handle" text NOT NULL,
	"binding_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x_accounts_fake_udid" CHECK ("scheduler"."x_accounts"."device_udid" like 'fake:%')
);
--> statement-breakpoint
CREATE TABLE "scheduler"."x_config_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"strategy" text DEFAULT 'daytime' NOT NULL,
	"persona_text" text NOT NULL,
	"persona_sha256" text NOT NULL,
	"post_prompt_text" text NOT NULL,
	"post_prompt_sha256" text NOT NULL,
	"comment_prompt_text" text NOT NULL,
	"comment_prompt_sha256" text NOT NULL,
	"base_url_env_name" text NOT NULL,
	"api_key_env_name" text NOT NULL,
	"model_env_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x_config_versions_strategy" CHECK ("scheduler"."x_config_versions"."strategy" = 'daytime')
);
--> statement-breakpoint
CREATE TABLE "scheduler"."x_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"tick_id" uuid,
	"event_type" text NOT NULL,
	"action" text,
	"reason" text,
	"conclusion" text,
	"note" text,
	"operator_id" text DEFAULT 'local-operator' NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduler"."x_ticks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"device_udid" text NOT NULL,
	"run_epoch" integer NOT NULL,
	"tick_seq" integer NOT NULL,
	"config_revision" integer NOT NULL,
	"binding_version" integer NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"execution_id" uuid,
	"claim_token" text,
	"stage" text DEFAULT 'queued' NOT NULL,
	"action" text,
	"outcome" text,
	"reason" text,
	"generated_text" text,
	"readback_text" text,
	"intent_at" timestamp with time zone,
	"quota_day" text,
	"quota_state" text DEFAULT 'none' NOT NULL,
	"evidence" jsonb,
	"resolution" text,
	"version" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x_ticks_stage" CHECK ("scheduler"."x_ticks"."stage" in ('queued', 'observing', 'generating', 'prepared', 'intent_recorded', 'completed')),
	CONSTRAINT "x_ticks_outcome" CHECK ("scheduler"."x_ticks"."outcome" is null or "scheduler"."x_ticks"."outcome" in ('idle', 'offline', 'scrolled', 'sent', 'ambiguous', 'halted', 'cancelled')),
	CONSTRAINT "x_ticks_quota_state" CHECK ("scheduler"."x_ticks"."quota_state" in ('none', 'reserved', 'counted', 'released')),
	CONSTRAINT "x_ticks_resolution" CHECK ("scheduler"."x_ticks"."resolution" is null or "scheduler"."x_ticks"."resolution" in ('not_sent', 'sent_elsewhere'))
);
--> statement-breakpoint
CREATE TABLE "scheduler"."x_workers" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"config_revision" integer NOT NULL,
	"run_epoch" integer DEFAULT 1 NOT NULL,
	"next_tick_seq" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'paused' NOT NULL,
	"phase" text DEFAULT 'browsing' NOT NULL,
	"next_action_at" timestamp with time zone,
	"current_tick_id" uuid,
	"bout_remaining" integer DEFAULT 0 NOT NULL,
	"offline_attempts" integer DEFAULT 0 NOT NULL,
	"halt_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x_workers_status" CHECK ("scheduler"."x_workers"."status" in ('paused', 'enabled', 'halted', 'ambiguous')),
	CONSTRAINT "x_workers_phase" CHECK ("scheduler"."x_workers"."phase" in ('browsing', 'rest', 'night', 'offline'))
);
--> statement-breakpoint
ALTER TABLE "scheduler"."pipeline_items" ALTER COLUMN "asset_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduler"."x_config_versions" ADD CONSTRAINT "x_config_versions_account_id_x_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "scheduler"."x_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduler"."x_events" ADD CONSTRAINT "x_events_account_id_x_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "scheduler"."x_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduler"."x_events" ADD CONSTRAINT "x_events_tick_id_x_ticks_id_fk" FOREIGN KEY ("tick_id") REFERENCES "scheduler"."x_ticks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduler"."x_ticks" ADD CONSTRAINT "x_ticks_account_id_x_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "scheduler"."x_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduler"."x_ticks" ADD CONSTRAINT "x_ticks_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "scheduler"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduler"."x_workers" ADD CONSTRAINT "x_workers_account_id_x_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "scheduler"."x_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "x_accounts_udid_idx" ON "scheduler"."x_accounts" USING btree ("device_udid");--> statement-breakpoint
CREATE UNIQUE INDEX "x_accounts_handle_idx" ON "scheduler"."x_accounts" USING btree (lower("expected_handle"));--> statement-breakpoint
CREATE UNIQUE INDEX "x_config_versions_revision_idx" ON "scheduler"."x_config_versions" USING btree ("account_id","revision");--> statement-breakpoint
CREATE INDEX "x_events_account_idx" ON "scheduler"."x_events" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "x_events_tick_idx" ON "scheduler"."x_events" USING btree ("tick_id");--> statement-breakpoint
CREATE UNIQUE INDEX "x_ticks_seq_idx" ON "scheduler"."x_ticks" USING btree ("account_id","run_epoch","tick_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "x_ticks_execution_idx" ON "scheduler"."x_ticks" USING btree ("execution_id") WHERE "scheduler"."x_ticks"."execution_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "x_ticks_open_idx" ON "scheduler"."x_ticks" USING btree ("account_id") WHERE "scheduler"."x_ticks"."finished_at" is null;--> statement-breakpoint
CREATE INDEX "x_ticks_quota_idx" ON "scheduler"."x_ticks" USING btree ("account_id","quota_day","action","quota_state");--> statement-breakpoint
CREATE INDEX "x_workers_due_idx" ON "scheduler"."x_workers" USING btree ("status","next_action_at");