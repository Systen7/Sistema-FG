CREATE TYPE "public"."tipo_lancamento" AS ENUM('adiantamento', 'desconto', 'acrescimo');--> statement-breakpoint
CREATE TABLE "lancamentos_acerto" (
	"id" serial PRIMARY KEY NOT NULL,
	"motorista_id" integer NOT NULL,
	"mes" text NOT NULL,
	"tipo" "tipo_lancamento" NOT NULL,
	"descricao" text NOT NULL,
	"valor" integer NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "viagens" ADD COLUMN "comissao_valor" integer;--> statement-breakpoint
ALTER TABLE "lancamentos_acerto" ADD CONSTRAINT "lancamentos_acerto_motorista_id_motoristas_id_fk" FOREIGN KEY ("motorista_id") REFERENCES "public"."motoristas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lancamentos_acerto_idx" ON "lancamentos_acerto" USING btree ("motorista_id","mes");