import { dataSaoPaulo } from "@bybus/core";
import { sql } from "drizzle-orm";
import type { Config } from "../../config.js";
import type { Db } from "../../db/cliente.js";
import { fbMetricasDia, fbPosts } from "../../db/schema.js";
import type { Cofre } from "../../seguranca/cripto.js";
import { buscarMeta, GRAPH_FACEBOOK, paginaConectada, VERSAO_META } from "./conexao.js";

/**
 * Leitura diária da Página do Facebook (dono, 14/12/2026): seguidores, alcance/engajamento do dia e posts com reações,
 * comentários e compartilhamentos. Só em modo real (produção ou INSTAGRAM_ENVIO_REAL, a mesma trava do Instagram).
 * Idempotente (upsert por dia e por post). Erro vira só o código da Meta, nunca texto.
 * A CONFIRMAR na documentação: campos da Página (followers_count, fan_count), métricas de insights da Página
 * (page_impressions_unique e page_post_engagements mudaram em 2025) e o resumo de reações/comentários dos posts.
 */

export interface ResultadoFacebook { executou: boolean; motivo?: "SIMULADO" | "DESCONECTADO"; dias: number; posts: number; falhas: string[] }

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
const diaMais = (dia: string, n: number) => { const d = new Date(`${dia}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const inicioDoDia = (dia: string) => Math.floor(Date.parse(`${dia}T00:00:00-03:00`) / 1000);
export const facebookReal = (c: Config) => c.AMBIENTE === "producao" || c.INSTAGRAM_ENVIO_REAL;

async function get<T>(caminho: string, query: Record<string, string | number>, token: string): Promise<{ ok: boolean; dados: T | null; codigo: string }> {
  const url = new URL(`${GRAPH_FACEBOOK}/${VERSAO_META}${caminho}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  try {
    const r = await buscarMeta(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    const j = (await r.json().catch(() => null)) as (T & { error?: { code?: unknown } }) | null;
    return { ok: r.ok, dados: r.ok ? j : null, codigo: r.ok ? "" : String(j?.error?.code ?? `HTTP_${r.status}`).slice(0, 20) };
  } catch (e) {
    return { ok: false, dados: null, codigo: e instanceof Error ? e.name : "ERRO" };
  }
}

export async function sincronizarFacebook(db: Db, c: Config, cofre: Cofre, agora = new Date()): Promise<ResultadoFacebook> {
  if (!facebookReal(c)) return { executou: false, motivo: "SIMULADO", dias: 0, posts: 0, falhas: [] };
  const p = await paginaConectada(db, cofre);
  if (!p) return { executou: false, motivo: "DESCONECTADO", dias: 0, posts: 0, falhas: [] };
  const falhas: string[] = [];
  const hoje = dataSaoPaulo(agora);

  const perfil = await get<{ followers_count?: number; fan_count?: number }>(`/${p.id}`, { fields: "followers_count,fan_count" }, p.token);
  if (!perfil.ok) falhas.push(`pagina:${perfil.codigo}`);
  const seguidores = num(perfil.dados?.followers_count ?? perfil.dados?.fan_count);

  let dias = 0;
  for (const dia of [diaMais(hoje, -1), hoje]) {
    const r = await get<{ data?: Array<{ name?: string; values?: Array<{ value?: number }> }> }>(`/${p.id}/insights`,
      { metric: "page_impressions_unique,page_post_engagements", period: "day", since: inicioDoDia(dia), until: inicioDoDia(diaMais(dia, 1)) }, p.token);
    if (!r.ok) falhas.push(`insights:${r.codigo}`);
    const valor = (nome: string) => num(r.dados?.data?.find((m) => m.name === nome)?.values?.[0]?.value);
    const valores = { alcance: valor("page_impressions_unique"), engajamento: valor("page_post_engagements"), ...(dia === hoje && seguidores !== null ? { seguidores } : {}) };
    if (!r.ok && !(dia === hoje && seguidores !== null)) continue;
    await db.insert(fbMetricasDia).values({ data: dia, ...valores }).onConflictDoUpdate({
      target: fbMetricasDia.data,
      set: {
        alcance: sql`coalesce(excluded.alcance, ${fbMetricasDia.alcance})`, engajamento: sql`coalesce(excluded.engajamento, ${fbMetricasDia.engajamento})`,
        seguidores: sql`coalesce(excluded.seguidores, ${fbMetricasDia.seguidores})`, atualizadoEm: new Date(),
      },
    });
    dias++;
  }

  const lista = await get<{ data?: Array<{ id?: string; message?: string; created_time?: string; permalink_url?: string; shares?: { count?: number }; reactions?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } }> }>(
    `/${p.id}/posts`, { fields: "id,message,created_time,permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)", limit: 50 }, p.token);
  if (!lista.ok) falhas.push(`posts:${lista.codigo}`);
  let posts = 0;
  for (const m of lista.dados?.data ?? []) {
    if (!m.id) continue;
    const publicadoEm = m.created_time ? new Date(m.created_time) : null;
    const v = {
      idExterno: m.id, texto: m.message?.slice(0, 2200) ?? null, link: m.permalink_url ?? null,
      publicadoEm: publicadoEm && !Number.isNaN(publicadoEm.getTime()) ? publicadoEm : null,
      reacoes: num(m.reactions?.summary?.total_count), comentarios: num(m.comments?.summary?.total_count), compartilhamentos: num(m.shares?.count) ?? 0,
    };
    await db.insert(fbPosts).values(v).onConflictDoUpdate({ target: fbPosts.idExterno, set: { ...v, atualizadoEm: new Date() } });
    posts++;
  }
  return { executou: true, dias, posts, falhas };
}
