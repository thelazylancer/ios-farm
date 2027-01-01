CREATE TABLE "scheduler"."x_queue_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_udid" text NOT NULL,
	"status" "scheduler"."pipeline_item_status" DEFAULT 'ready' NOT NULL,
	"text" text NOT NULL,
	"execution_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "scheduler"."x_queue_items" ADD CONSTRAINT "x_queue_items_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "scheduler"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "x_queue_items_device_status_idx" ON "scheduler"."x_queue_items" USING btree ("device_udid","status","created_at");
