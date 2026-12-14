CREATE TABLE IF NOT EXISTS "fb_metricas_dia" (
	"data" date PRIMARY KEY NOT NULL,
	"seguidores" integer,
	"alcance" integer,
	"engajamento" integer,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fb_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"id_externo" text NOT NULL,
	"texto" text,
	"link" text,
	"publicado_em" timestamp with time zone,
	"reacoes" integer,
	"comentarios" integer,
	"compartilhamentos" integer,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fb_posts_externo_uq" ON "fb_posts" USING btree ("id_externo");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fb_posts_data_idx" ON "fb_posts" USING btree ("publicado_em");