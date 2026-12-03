CREATE TABLE "search_docs" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"hash" text NOT NULL,
	"chunks" integer DEFAULT 0 NOT NULL,
	"doc_updated_at" timestamp with time zone,
	"indexed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "search_docs_source_idx" ON "search_docs" USING btree ("source","external_id");