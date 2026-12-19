import { CAMPOS_FIXOS_FOLHA, CAMPOS_FOLHA, competenciaAnterior, totaisFolha, type CampoFolha, type ValoresFolha } from "@bybus/core";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditar } from "../auditoria.js";
import type { Contexto } from "../app.js";
import { folhaPagamento, pessoas } from "../db/schema.js";
import { podeUnidade } from "../seguranca/escopo.js";
import { ErroHttp, exigir, type UsuarioSessao } from "../seguranca/sessao.js";

/**
 * Financeiro → Folha de pagamento (dono, 19/12/2026). Uma linha por colaborador e mês, com os campos do descritivo da folha.
 * Salário é dado pessoal: só quem tem folha:ver; lança quem tem folha:gerenciar; a auditoria guarda quem mexeu, nunca os valores.
 * Colaboradores vêm do cadastro "Guias e colaboradores" (sem digitar o nome de novo), das praças de quem acessa.
 */
const competencia = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido (use AAAA-MM).");
const CHAVES = CAMPOS_FOLHA.map((c) => c.chave) as [CampoFolha, ...CampoFolha[]];
const valor = z.number().int().min(0).max(100_000_000); // até R$ 1 milhão por campo
const esquemaValores = z.object(Object.fromEntries(CHAVES.map((k) => [k, valor.optional()])) as Record<CampoFolha, z.ZodOptional<typeof valor>>).strict();
const ROTULO_PAPEL: Record<string, string> = { GUIA: "Guia", MOTORISTA: "Motorista", COLABORADOR: "Colaborador", PARCEIRO: "Parceiro" };

/** Só os campos conhecidos, sem zeros (o que não veio vale zero). */
/** Colaborador sem praça definida atende todas (mesma regra do cadastro de pessoas). */
const daPraca = (u: UsuarioSessao, unidadeId: string | null) => !unidadeId || podeUnidade(u, unidadeId);

function limpar(v: Partial<ValoresFolha>): Record<string, number> {
  return Object.fromEntries(Object.entries(v).filter(([k, x]) => CHAVES.includes(k as CampoFolha) && typeof x === "number" && x > 0));
}

export async function rotasFolha(app: FastifyInstance, { db, config }: Contexto) {
  const ver = { preHandler: exigir(config, "folha:ver") };
  const gerenciar = { preHandler: exigir(config, "folha:gerenciar") };

  const pessoaDaPraca = async (u: UsuarioSessao, pessoaId: string) => {
    const [p] = await db.select().from(pessoas).where(eq(pessoas.id, pessoaId));
    if (!p || !daPraca(u, p.unidadeId)) throw new ErroHttp(404, "NAO_ENCONTRADO", "Colaborador não encontrado.");
    return p;
  };
  const linhaDaPraca = async (u: UsuarioSessao, id: string) => {
    const [l] = await db.select({ f: folhaPagamento, unidadeId: pessoas.unidadeId }).from(folhaPagamento).innerJoin(pessoas, eq(pessoas.id, folhaPagamento.pessoaId)).where(eq(folhaPagamento.id, id));
    if (!l || !daPraca(u, l.unidadeId)) throw new ErroHttp(404, "NAO_ENCONTRADO", "Linha da folha não encontrada.");
    return l.f;
  };

  app.get("/api/financeiro/folha", ver, async (req) => {
    const { competencia: mes } = z.object({ competencia }).parse(req.query);
    const u = req.usuario!;
    const linhas = (await db.select({ f: folhaPagamento, nome: pessoas.nome, unidadeId: pessoas.unidadeId }).from(folhaPagamento)
      .innerJoin(pessoas, eq(pessoas.id, folhaPagamento.pessoaId)).where(eq(folhaPagamento.competencia, mes)).orderBy(asc(pessoas.nome)))
      .filter((l) => daPraca(u, l.unidadeId))
      .map((l) => ({ id: l.f.id, pessoaId: l.f.pessoaId, nome: l.nome, funcao: l.f.funcao, observacao: l.f.observacao, valores: l.f.valores, totais: totaisFolha(l.f.valores) }));
    const soma = Object.fromEntries(CHAVES.map((k) => [k, linhas.reduce((t, l) => t + (l.valores[k] ?? 0), 0)]));
    const jaNaFolha = new Set(linhas.map((l) => l.pessoaId));
    const disponiveis = (await db.select({ id: pessoas.id, nome: pessoas.nome, papeis: pessoas.papeis, unidadeId: pessoas.unidadeId }).from(pessoas).where(eq(pessoas.ativo, true)).orderBy(asc(pessoas.nome)))
      .filter((p) => daPraca(u, p.unidadeId) && !jaNaFolha.has(p.id) && !(p.papeis.length === 1 && p.papeis[0] === "PARCEIRO"))
      .map((p) => ({ id: p.id, nome: p.nome, funcao: p.papeis.map((x) => ROTULO_PAPEL[x] ?? x).join(" / ") || null }));
    const anterior = await db.select({ id: folhaPagamento.id }).from(folhaPagamento).where(eq(folhaPagamento.competencia, competenciaAnterior(mes))).limit(1);
    return { competencia: mes, linhas, totais: { campos: soma, ...totaisFolha(soma) }, disponiveis, temMesAnterior: anterior.length > 0 };
  });

  const corpo = z.object({ funcao: z.string().trim().max(80).nullish(), observacao: z.string().trim().max(500).nullish(), valores: esquemaValores.default({}) });

  app.post("/api/financeiro/folha", gerenciar, async (req) => {
    const b = corpo.extend({ competencia, pessoaId: z.string().uuid() }).parse(req.body);
    const u = req.usuario!;
    const p = await pessoaDaPraca(u, b.pessoaId);
    const [ja] = await db.select({ id: folhaPagamento.id }).from(folhaPagamento).where(and(eq(folhaPagamento.competencia, b.competencia), eq(folhaPagamento.pessoaId, p.id)));
    if (ja) throw new ErroHttp(409, "JA_NA_FOLHA", "Esse colaborador já está na folha deste mês.");
    const [nova] = await db.insert(folhaPagamento).values({
      competencia: b.competencia, pessoaId: p.id, funcao: b.funcao || p.papeis.map((x) => ROTULO_PAPEL[x] ?? x).join(" / ") || null,
      observacao: b.observacao || null, valores: limpar(b.valores), atualizadoPor: u.id,
    }).returning();
    await auditar(db, req, "FOLHA_LINHA_CRIADA", { tipo: "folha_pagamento", id: nova!.id }, { competencia: b.competencia, pessoaId: p.id });
    return { id: nova!.id };
  });

  app.put("/api/financeiro/folha/:id", gerenciar, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = corpo.parse(req.body);
    const l = await linhaDaPraca(req.usuario!, id);
    await db.update(folhaPagamento).set({ funcao: b.funcao || null, observacao: b.observacao || null, valores: limpar(b.valores), atualizadoEm: new Date(), atualizadoPor: req.usuario!.id }).where(eq(folhaPagamento.id, l.id));
    // Sem valores na auditoria (dado pessoal): só quem mexeu, em quê e quando.
    await auditar(db, req, "FOLHA_LINHA_EDITADA", { tipo: "folha_pagamento", id }, { competencia: l.competencia, pessoaId: l.pessoaId });
    return { ok: true };
  });

  app.delete("/api/financeiro/folha/:id", gerenciar, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const l = await linhaDaPraca(req.usuario!, id);
    await db.delete(folhaPagamento).where(eq(folhaPagamento.id, l.id));
    await auditar(db, req, "FOLHA_LINHA_EXCLUIDA", { tipo: "folha_pagamento", id }, { competencia: l.competencia, pessoaId: l.pessoaId });
    return { ok: true };
  });

  /** Começa o mês com os colaboradores do mês anterior e os valores fixos (salário, anuênio, vales, consignado); os variáveis começam zerados. */
  app.post("/api/financeiro/folha/copiar", gerenciar, async (req) => {
    const { competencia: mes } = z.object({ competencia }).parse(req.body);
    const u = req.usuario!;
    const origem = (await db.select({ f: folhaPagamento, unidadeId: pessoas.unidadeId, ativo: pessoas.ativo }).from(folhaPagamento)
      .innerJoin(pessoas, eq(pessoas.id, folhaPagamento.pessoaId)).where(eq(folhaPagamento.competencia, competenciaAnterior(mes))))
      .filter((l) => l.ativo && daPraca(u, l.unidadeId));
    if (!origem.length) throw new ErroHttp(400, "SEM_MES_ANTERIOR", "O mês anterior não tem folha para copiar.");
    const ja = new Set((await db.select({ p: folhaPagamento.pessoaId }).from(folhaPagamento).where(eq(folhaPagamento.competencia, mes))).map((x) => x.p));
    const novas = origem.filter((l) => !ja.has(l.f.pessoaId)).map((l) => ({
      competencia: mes, pessoaId: l.f.pessoaId, funcao: l.f.funcao, atualizadoPor: u.id,
      valores: Object.fromEntries(CAMPOS_FIXOS_FOLHA.filter((k) => (l.f.valores[k] ?? 0) > 0).map((k) => [k, l.f.valores[k]!])),
    }));
    if (novas.length) await db.insert(folhaPagamento).values(novas);
    await auditar(db, req, "FOLHA_MES_COPIADO", { tipo: "folha_pagamento" }, { competencia: mes, linhas: novas.length });
    return { copiadas: novas.length };
  });
}
