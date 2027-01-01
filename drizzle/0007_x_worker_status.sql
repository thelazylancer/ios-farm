-- `x_workers.status` is the only runtime status and has three values:
-- enabled / paused / halted. The fake-era `ambiguous` value is retired; a
-- send result that needs review lives on `x_ticks.outcome`, not here.
update scheduler.x_workers set status = 'halted' where status = 'ambiguous';
--> statement-breakpoint
alter table scheduler.x_workers drop constraint if exists x_workers_status;
--> statement-breakpoint
alter table scheduler.x_workers add constraint x_workers_status
  check (status in ('paused', 'enabled', 'halted'));
