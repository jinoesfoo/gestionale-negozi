CREATE TABLE "ops_backup_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ok" boolean NOT NULL,
	"size_bytes" bigint,
	"message" text,
	CONSTRAINT "ops_backup_runs_kind_check" CHECK (kind IN ('full', 'diff', 'restore_test', 'mirror', 'mirror_check')),
	CONSTRAINT "ops_backup_runs_finished_after_started_check" CHECK (finished_at >= started_at),
	CONSTRAINT "ops_backup_runs_size_bytes_check" CHECK (size_bytes >= 0)
);
--> statement-breakpoint
CREATE TABLE "ops_host_metrics" (
	"recorded_at" timestamp with time zone PRIMARY KEY DEFAULT now() NOT NULL,
	"disk_used_pct" smallint NOT NULL,
	"mem_used_pct" smallint NOT NULL,
	CONSTRAINT "ops_host_metrics_disk_used_pct_check" CHECK (disk_used_pct BETWEEN 0 AND 100),
	CONSTRAINT "ops_host_metrics_mem_used_pct_check" CHECK (mem_used_pct BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE INDEX "ops_backup_runs_kind_finished_at_idx" ON "ops_backup_runs" USING btree ("kind","finished_at" DESC NULLS LAST);