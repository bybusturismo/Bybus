CREATE TABLE IF NOT EXISTS "veiculos_documentos_anexos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"documento_id" uuid NOT NULL,
	"nome_arquivo" text NOT NULL,
	"mime" text NOT NULL,
	"tamanho" integer NOT NULL,
	"dados_cifrados" text NOT NULL,
	"enviado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "veiculos_documentos_anexos" ADD CONSTRAINT "veiculos_documentos_anexos_documento_id_veiculos_documentos_id_fk" FOREIGN KEY ("documento_id") REFERENCES "public"."veiculos_documentos"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "veiculos_documentos_anexos" ADD CONSTRAINT "veiculos_documentos_anexos_enviado_por_usuarios_id_fk" FOREIGN KEY ("enviado_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "veiculos_documentos_anexos_doc_idx" ON "veiculos_documentos_anexos" USING btree ("documento_id");