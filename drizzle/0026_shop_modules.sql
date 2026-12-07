CREATE TABLE "shop_modules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"shop_id" uuid NOT NULL,
	"module_code" text NOT NULL,
	"source" text NOT NULL,
	"stripe_subscription_item_id" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"trial_reminder_sent_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_modules_source_check" CHECK (source IN ('plan', 'purchase', 'trial', 'gift')),
	CONSTRAINT "shop_modules_stripe_item_check" CHECK ((stripe_subscription_item_id IS NOT NULL) = (source IN ('plan', 'purchase'))),
	CONSTRAINT "shop_modules_trial_ends_check" CHECK (source <> 'trial' OR ends_at IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "shop_modules" ADD CONSTRAINT "shop_modules_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_modules" ADD CONSTRAINT "shop_modules_module_code_modules_code_fk" FOREIGN KEY ("module_code") REFERENCES "public"."modules"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shop_modules_one_trial" ON "shop_modules" USING btree ("shop_id","module_code") WHERE source = 'trial';--> statement-breakpoint
CREATE INDEX "shop_modules_shop_module_idx" ON "shop_modules" USING btree ("shop_id","module_code");