ALTER TABLE "scheduler"."x_config_versions" DROP CONSTRAINT "x_config_versions_strategy";
--> statement-breakpoint
ALTER TABLE "scheduler"."x_config_versions" ADD CONSTRAINT "x_config_versions_strategy" CHECK ("scheduler"."x_config_versions"."strategy" in ('daytime', 'light', 'dense'));
--> statement-breakpoint
ALTER TABLE "scheduler"."x_config_versions" ADD COLUMN "strategy_config" jsonb DEFAULT '{}'::jsonb NOT NULL;
