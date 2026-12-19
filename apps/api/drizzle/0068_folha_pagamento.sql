CREATE TABLE IF NOT EXISTS "folha_pagamento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"competencia" text NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"funcao" text,
	"valores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"observacao" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_por" uuid
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "folha_pagamento" ADD CONSTRAINT "folha_pagamento_pessoa_id_pessoas_id_fk" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "folha_pagamento" ADD CONSTRAINT "folha_pagamento_atualizado_por_usuarios_id_fk" FOREIGN KEY ("atualizado_por") REFERENCES "public"."usuarios"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "folha_competencia_pessoa_uq" ON "folha_pagamento" USING btree ("competencia","pessoa_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folha_competencia_idx" ON "folha_pagamento" USING btree ("competencia");