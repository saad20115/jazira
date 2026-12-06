import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "quote_requests_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"quote_attachments_id" integer
  );
  
  CREATE TABLE "quote_attachments" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"original_name" varchar NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"url" varchar,
  	"thumbnail_u_r_l" varchar,
  	"filename" varchar,
  	"mime_type" varchar,
  	"filesize" numeric,
  	"width" numeric,
  	"height" numeric
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "quote_attachments_id" integer;
  ALTER TABLE "quote_requests_rels" ADD CONSTRAINT "quote_requests_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."quote_requests"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "quote_requests_rels" ADD CONSTRAINT "quote_requests_rels_quote_attachments_fk" FOREIGN KEY ("quote_attachments_id") REFERENCES "public"."quote_attachments"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "quote_requests_rels_order_idx" ON "quote_requests_rels" USING btree ("order");
  CREATE INDEX "quote_requests_rels_parent_idx" ON "quote_requests_rels" USING btree ("parent_id");
  CREATE INDEX "quote_requests_rels_path_idx" ON "quote_requests_rels" USING btree ("path");
  CREATE INDEX "quote_requests_rels_quote_attachments_id_idx" ON "quote_requests_rels" USING btree ("quote_attachments_id");
  CREATE INDEX "quote_attachments_created_at_idx" ON "quote_attachments" USING btree ("created_at");
  CREATE INDEX "quote_attachments_updated_at_idx" ON "quote_attachments" USING btree ("updated_at");
  CREATE UNIQUE INDEX "quote_attachments_filename_idx" ON "quote_attachments" USING btree ("filename");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_quote_attachments_fk" FOREIGN KEY ("quote_attachments_id") REFERENCES "public"."quote_attachments"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_quote_attachments_id_idx" ON "payload_locked_documents_rels" USING btree ("quote_attachments_id");`)
}

// The generated down() dropped `quote_attachments` CASCADE before the locked-documents foreign key,
// so CASCADE had already removed the key and the explicit DROP CONSTRAINT failed. The key and its
// index go first now (the P5-T1 migration had the same order problem).
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_quote_attachments_fk";
  DROP INDEX "payload_locked_documents_rels_quote_attachments_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "quote_attachments_id";
  ALTER TABLE "quote_requests_rels" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "quote_attachments" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "quote_requests_rels" CASCADE;
  DROP TABLE "quote_attachments" CASCADE;`)
}
