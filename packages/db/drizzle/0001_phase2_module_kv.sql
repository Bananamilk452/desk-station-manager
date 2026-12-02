CREATE TABLE "module_kv" (
	"module_id" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_kv_module_id_key_pk" PRIMARY KEY("module_id","key")
);
