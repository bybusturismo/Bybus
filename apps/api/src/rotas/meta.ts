import { dataSaoPaulo, melhoresHorarios, rankingPosts, somarDiasIso as somarDias } from "@bybus/core";
import { and, asc, gte, lte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditar } from "../auditoria.js";
import type { Contexto } from "../app.js";
import { fbMetricasDia, fbPosts } from "../db/schema.js";
import { ErroHttp, exigir } from "../seguranca/sessao.js";
import { sincronizarInstagram } from "../servicos/instagram/dados.js";
import {
  concluirConexaoMeta, desconectarMeta, escolherPaginaMeta, estadoMeta, paginaConectada, salvarAppMeta, urlConectarMeta,
} from "../servicos/meta/conexao.js";
import { facebookReal, sincronizarFacebook } from "../servicos/meta/facebook.js";

const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Marketing → Facebook e conexão com a Meta (dono, 14/12/2026). Quem gerencia o Marketing liga o app e clica em
 * "Conectar com Facebook"; quem vê o Marketing lê os números. Segredos e tokens nunca saem do servidor.
 */
export async function rotasMeta(app: FastifyInstance, { db, config, cofre }: Contexto) {
  const ver = { preHandler: exigir(config, "marketing:ver") };
  const gerenciar = { preHandler: exigir(config, "marketing:gerenciar") };

  app.get("/api/marketing/meta/conexao", gerenciar, async (req) => estadoMeta(db, config, req.usuario!.id));

  app.put("/api/marketing/meta/app", { ...gerenciar, config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } }, async (req) => {
    const b = z.object({ appId: z.string().max(40), segredo: z.string().max(200) }).parse(req.body);
    const r = await salvarAppMeta(db, cofre, b.appId, b.segredo, req.usuario!.id);
    await auditar(db, req, "META_APP_SALVO", { tipo: "configuracao" }, { appId: r.appId });
    return r;
  });

  app.get("/api/marketing/meta/conectar", gerenciar, async (req) => ({ url: await urlConectarMeta(db, config, cofre, req.usuario!.id) }));

  /**
   * Volta do Facebook. Rota SEM login de propósito: o cookie de sessão é SameSite=strict e não vem numa navegação que começa no
   * facebook.com. Quem pediu é conferido pelo `state` (aleatório, uso único, 10 min). Só aceita code/state; devolve sempre um
   * redirecionamento para a tela, com o nosso código de erro (nunca texto da Meta).
   */
  app.get("/api/marketing/meta/retorno", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = z.object({ code: z.string().max(2000).optional(), state: z.string().max(200).optional(), error: z.string().max(200).optional() }).parse(req.query);
    if (q.error || !q.code || !q.state) return reply.redirect("/marketing/facebook?meta=cancelado");
    try {
      const r = await concluirConexaoMeta(db, config, cofre, q.code, q.state);
      if (r.resultado === "conectado") await auditar(db, req, "META_CONECTADA", { tipo: "configuracao" }, {}, r.usuarioId);
      return reply.redirect(`/marketing/facebook?meta=${r.resultado}`);
    } catch (e) {
      const codigo = e instanceof ErroHttp ? e.codigo : "ERRO";
      return reply.redirect(`/marketing/facebook?meta=erro&codigo=${encodeURIComponent(codigo)}`);
    }
  });

  app.post("/api/marketing/meta/pagina", gerenciar, async (req) => {
    const { paginaId } = z.object({ paginaId: z.string().regex(/^\d{3,30}$/) }).parse(req.body);
    const r = await escolherPaginaMeta(db, config, cofre, req.usuario!.id, paginaId);
    await auditar(db, req, "META_CONECTADA", { tipo: "configuracao" }, { escolhida: true });
    return r;
  });

  app.delete("/api/marketing/meta/conexao", gerenciar, async (req) => {
    await desconectarMeta(db, config, cofre);
    await auditar(db, req, "META_DESCONECTADA", { tipo: "configuracao" }, {});
    return { ok: true };
  });

  // ---------- Dados da Página do Facebook ----------
  app.get("/api/marketing/facebook", ver, async (req) => {
    const q = z.object({ de: dataIso.optional(), ate: dataIso.optional() }).parse(req.query);
    const ate = q.ate ?? dataSaoPaulo(new Date());
    const de = q.de ?? somarDias(ate, -29);
    if (de > ate || (Date.parse(ate) - Date.parse(de)) / 86_400_000 > 400) throw new ErroHttp(400, "PERIODO_INVALIDO", "Período inválido (máximo de 400 dias).");
    const serie = await db.select().from(fbMetricasDia).where(and(gte(fbMetricasDia.data, de), lte(fbMetricasDia.data, ate))).orderBy(asc(fbMetricasDia.data));
    const comSeg = serie.filter((d) => d.seguidores !== null);
    const posts = await db.select().from(fbPosts).where(and(gte(fbPosts.publicadoEm, new Date(`${de}T00:00:00-03:00`)), lte(fbPosts.publicadoEm, new Date(`${ate}T23:59:59.999-03:00`))));
    // mesmas regras do Instagram: engajamento = reações + comentários + compartilhamentos
    const metricas = posts.map((p) => ({ ...p, curtidas: p.reacoes, salvamentos: 0, alcance: null }));
    const [{ ultima } = { ultima: null as Date | null }] = await db.select({ ultima: sql<Date | null>`max(${fbMetricasDia.atualizadoEm})` }).from(fbMetricasDia);
    const pagina = await paginaConectada(db, cofre);
    return {
      modo: { conectado: !!pagina, real: facebookReal(config), pagina: pagina?.nome ?? null }, periodo: { de, ate }, atualizadoEm: ultima,
      resumo: {
        seguidores: comSeg.length ? comSeg[comSeg.length - 1]!.seguidores : null,
        variacaoSeguidores: comSeg.length >= 2 ? comSeg[comSeg.length - 1]!.seguidores! - comSeg[0]!.seguidores! : null,
        alcance: serie.reduce((s, d) => s + (d.alcance ?? 0), 0), posts: posts.length,
        engajamento: posts.reduce((s, p) => s + (p.reacoes ?? 0) + (p.comentarios ?? 0) + (p.compartilhamentos ?? 0), 0),
      },
      serie: serie.map((d) => ({ data: d.data, seguidores: d.seguidores, alcance: d.alcance })),
      ranking: rankingPosts(metricas, 10).map((p) => ({ id: p.id, texto: p.texto?.slice(0, 140) ?? null, link: p.link, publicadoEm: p.publicadoEm, reacoes: p.reacoes, comentarios: p.comentarios, compartilhamentos: p.compartilhamentos, engajamento: p.engajamento })),
      melhores: melhoresHorarios(metricas),
    };
  });

  /** Lê agora a Página do Facebook e o Instagram ligado a ela. */
  app.post("/api/marketing/facebook/atualizar", { ...gerenciar, config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req) => {
    const facebook = await sincronizarFacebook(db, config, cofre);
    const instagram = await sincronizarInstagram(db, config);
    await auditar(db, req, "META_DADOS_ATUALIZADOS", { tipo: "marketing" }, { facebook: facebook.executou, instagram: instagram.executou, falhas: facebook.falhas.length + instagram.falhas.length });
    return { facebook, instagram };
  });
}
