-- Config revisions are bound to the account binding they were saved under.
-- Changing the expected handle bumps x_accounts.binding_version; revisions
-- from an older binding must not run under the new handle.
alter table scheduler.x_config_versions
  add column if not exists binding_version integer not null default 1;
--> statement-breakpoint
update scheduler.x_config_versions c
   set binding_version = a.binding_version
  from scheduler.x_accounts a
 where c.account_id = a.id;
