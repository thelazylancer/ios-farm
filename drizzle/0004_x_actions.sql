ALTER TABLE "scheduler"."x_ticks" DROP CONSTRAINT "x_ticks_outcome";
--> statement-breakpoint
ALTER TABLE "scheduler"."x_ticks" ADD CONSTRAINT "x_ticks_outcome" CHECK ("scheduler"."x_ticks"."outcome" is null or "scheduler"."x_ticks"."outcome" in ('idle', 'offline', 'scrolled', 'sent', 'liked', 'ambiguous', 'halted', 'cancelled'));
