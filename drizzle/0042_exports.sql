CREATE TABLE "exports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"shop_id" uuid NOT NULL,
	"requested_by" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"object_key" text,
	"size_bytes" bigint,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exports_status_check" CHECK ("exports"."status" IN ('queued', 'running', 'ready', 'failed', 'expired')),
	CONSTRAINT "exports_object_key_check" CHECK ("exports"."object_key" IS NULL OR "exports"."object_key" = 'shops/' || "exports"."shop_id" || '/exports/' || "exports"."id" || '.zip')
);
--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exports_shop_created_idx" ON "exports" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "exports_one_active" ON "exports" USING btree ("shop_id") WHERE "exports"."status" IN ('queued', 'running');