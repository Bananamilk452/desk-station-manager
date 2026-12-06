CREATE TABLE "file_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"path" text NOT NULL,
	"blob_hash" text NOT NULL,
	"size" bigint NOT NULL,
	"mtime" timestamp with time zone,
	"source" text NOT NULL,
	"phase" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "share_access_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"link_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"user_agent" text,
	"result" text NOT NULL,
	"detail" text
);
--> statement-breakpoint
CREATE TABLE "share_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"path" text NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"password_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"max_downloads" integer,
	"download_count" integer DEFAULT 0 NOT NULL,
	"notify" boolean DEFAULT false NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_access_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "share_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "version_blobs" (
	"hash" text PRIMARY KEY NOT NULL,
	"size" bigint NOT NULL,
	"stored_size" bigint NOT NULL,
	"codec" text NOT NULL,
	"ref_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_versions" ADD CONSTRAINT "file_versions_blob_hash_version_blobs_hash_fk" FOREIGN KEY ("blob_hash") REFERENCES "public"."version_blobs"("hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_access_log" ADD CONSTRAINT "share_access_log_link_id_share_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."share_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_versions_path_idx" ON "file_versions" USING btree ("path","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "file_versions_blob_idx" ON "file_versions" USING btree ("blob_hash");--> statement-breakpoint
CREATE INDEX "file_versions_deleted_idx" ON "file_versions" USING btree ("deleted_at") WHERE "file_versions"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "share_access_log_link_idx" ON "share_access_log" USING btree ("link_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "share_access_log_at_idx" ON "share_access_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "share_links_path_idx" ON "share_links" USING btree ("path");--> statement-breakpoint
CREATE INDEX "share_links_expires_idx" ON "share_links" USING btree ("expires_at");