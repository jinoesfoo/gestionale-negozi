CREATE TABLE "issued_invoices_archive" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source_shop_id" uuid NOT NULL,
	"shop_legal_name" text,
	"shop_vat_number" text,
	"shop_tax_code" text,
	"stripe_invoice_id" text NOT NULL,
	"kind" text NOT NULL,
	"refund_id" text,
	"provider_id" text,
	"status" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"bollo_cents" integer NOT NULL,
	"document_number" text NOT NULL,
	"document_date" date NOT NULL,
	"issued_at" timestamp with time zone,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issued_invoices_archive_kind_check" CHECK ("issued_invoices_archive"."kind" IN ('invoice', 'credit_note')),
	CONSTRAINT "issued_invoices_archive_status_check" CHECK ("issued_invoices_archive"."status" IN ('sent', 'accepted', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "sdi_document_counters" (
	"year" integer PRIMARY KEY NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sdi_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"shop_id" uuid NOT NULL,
	"stripe_invoice_id" text NOT NULL,
	"kind" text NOT NULL,
	"refund_id" text,
	"provider_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"amount_cents" integer NOT NULL,
	"bollo_cents" integer NOT NULL,
	"document_number" text NOT NULL,
	"document_date" date NOT NULL,
	"stripe_invoice_number" text,
	"lines" jsonb NOT NULL,
	"issued_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sdi_invoices_kind_check" CHECK ("sdi_invoices"."kind" IN ('invoice', 'credit_note')),
	CONSTRAINT "sdi_invoices_status_check" CHECK ("sdi_invoices"."status" IN ('queued', 'sent', 'accepted', 'rejected', 'error')),
	CONSTRAINT "sdi_invoices_refund_check" CHECK (("sdi_invoices"."kind" = 'credit_note') = ("sdi_invoices"."refund_id" IS NOT NULL)),
	CONSTRAINT "sdi_invoices_bollo_check" CHECK ("sdi_invoices"."bollo_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "sdi_invoices" ADD CONSTRAINT "sdi_invoices_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sdi_invoices_invoice_uniq" ON "sdi_invoices" USING btree ("stripe_invoice_id") WHERE "sdi_invoices"."kind" = 'invoice' AND "sdi_invoices"."status" <> 'rejected';--> statement-breakpoint
CREATE UNIQUE INDEX "sdi_invoices_refund_uniq" ON "sdi_invoices" USING btree ("refund_id") WHERE "sdi_invoices"."kind" = 'credit_note' AND "sdi_invoices"."status" <> 'rejected';