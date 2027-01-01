alter table scheduler.x_accounts drop constraint if exists x_accounts_fake_udid;
--> statement-breakpoint
alter table scheduler.x_accounts add column if not exists verified_at timestamptz;
--> statement-breakpoint
alter table scheduler.x_accounts add column if not exists app_version text;
--> statement-breakpoint
create table if not exists scheduler.x_sessions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references scheduler.x_accounts(id) on delete restrict,
  execution_id uuid,
  config_revision integer not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  outcome text,
  halt_reason text
);
--> statement-breakpoint
alter table scheduler.x_ticks add column if not exists session_id uuid references scheduler.x_sessions(id);
--> statement-breakpoint
alter table scheduler.x_ticks add column if not exists strategy_id text;
--> statement-breakpoint
alter table scheduler.x_ticks add column if not exists target_text_hash text;
--> statement-breakpoint
alter table scheduler.x_ticks add column if not exists readback_text text;
--> statement-breakpoint
alter table scheduler.x_ticks alter column run_epoch drop not null;
--> statement-breakpoint
alter table scheduler.x_ticks alter column tick_seq drop not null;
--> statement-breakpoint
drop index if exists scheduler.x_ticks_seq_idx;
