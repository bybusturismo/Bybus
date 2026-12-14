import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Config } from "../../config.js";
import type { Db } from "../../db/cliente.js";
import { configuracoes } from "../../db/schema.js";
import type { Cofre } from "../../seguranca/cripto.js";
import { ErroHttp } from "../../seguranca/sessao.js";

/**
 * Conexão com a Meta pela tela (dono, 14/12/2026: "integração do Facebook e Instagram da forma mais básica e fácil possível").
 * Um botão só, "Conectar com Facebook": a pessoa entra com o Facebook que administra a Página da By Bus e autoriza; o sistema
 * guarda o token da Página (não vence, por vir de um token longo) e descobre o Instagram profissional ligado a ela.
 * Com isso: Página do Facebook (seguidores e posts) e Instagram (pela Página, na graph.facebook.com).
 *
 * Antes do botão, quem gerencia cola na tela o "ID do app" e a "Chave secreta" do app criado em developers.facebook.com
 * (o app fica em modo de desenvolvimento: quem tem função no app pode autorizar tudo, sem revisão da Meta).
 * Segredo e tokens ficam cifrados no cofre (tabela `configuracoes`); nunca voltam para a tela nem vão para log/auditoria.
 * Se o servidor tiver INSTAGRAM_TOKEN no .env, o Instagram do servidor vale (o Facebook continua pela tela).
 * A CONFIRMAR na documentação da Meta: versão da Graph API, escopos e campos marcados abaixo.
 */

export const GRAPH_FACEBOOK = "https://graph.facebook.com";
export const VERSAO_META = "v23.0"; // a confirmar
/** SÓ LEITURA (dono, 14/12/2026: a agência de tráfego usa as mesmas contas; nada pode ser alterado). Sem escopo de publicar, responder, gerenciar a empresa ou criar anúncio. A CONFIRMAR: nomes atuais dos escopos. */
export const ESCOPOS_META = ["pages_show_list", "pages_read_engagement", "read_insights", "instagram_basic", "instagram_manage_insights", "ads_read"];
const CHAVE_APP = "meta.app";
const CHAVE_CONEXAO = "meta.conexao";

interface AppMeta { appId: string; nome: string | null; segredo: string }
export interface PaginaMeta { id: string; nome: string; token: string; igId: string | null; igUsuario: string | null }
interface ConexaoMeta { paginaId: string; paginaNome: string; paginaToken: string; igId: string | null; igUsuario: string | null; conectadoEm: string; conectadoPor: string }

let buscar: typeof fetch = (...a) => fetch(...a);
/** Só para testes: troca o fetch das chamadas da Meta desta conexão e da leitura do Facebook. */
export function definirBuscaMeta(f: typeof fetch | null) { buscar = f ?? ((...a) => fetch(...a)); }
export const buscarMeta = (...a: Parameters<typeof fetch>) => buscar(...a);

async function lerJson<T>(db: Db, chave: string): Promise<T | null> {
  const [l] = await db.select({ valor: configuracoes.valor }).from(configuracoes).where(eq(configuracoes.chave, chave));
  if (!l?.valor) return null;
  try { return JSON.parse(l.valor) as T; } catch { return null; }
}
async function gravarJson(db: Db, chave: string, x: unknown, usuarioId: string | null) {
  if (x === null) { await db.delete(configuracoes).where(eq(configuracoes.chave, chave)); return; }
  const valor = JSON.stringify(x);
  await db.insert(configuracoes).values({ chave, valor, atualizadoPor: usuarioId })
    .onConflictDoUpdate({ target: configuracoes.chave, set: { valor, atualizadoPor: usuarioId, atualizadoEm: new Date() } });
}

export const urlRetornoMeta = (c: Config) => (c.URL_PUBLICA ? `${c.URL_PUBLICA.replace(/\/$/, "")}/api/marketing/meta/retorno` : null);

async function getMeta<T>(caminho: string, query: Record<string, string>, token?: string): Promise<{ ok: boolean; status: number; dados: T | null }> {
  const url = new URL(`${GRAPH_FACEBOOK}/${VERSAO_META}${caminho}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  try {
    const r = await buscar(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(30_000) });
    return { ok: r.ok, status: r.status, dados: (await r.json().catch(() => null)) as T | null };
  } catch {
    return { ok: false, status: 0, dados: null };
  }
}

// ------------------------------------------------------------------ Instagram pela Página (config da API)

/** Guarda, por config, o que veio do .env (o do servidor sempre vence) e o endereço original da Graph do Instagram. */
const original = new WeakMap<Config, { igDoServidor: boolean; graphUrl: string }>();
function base(c: Config) {
  if (!original.has(c)) original.set(c, { igDoServidor: !!c.INSTAGRAM_TOKEN && !!c.INSTAGRAM_CONTA_ID, graphUrl: c.INSTAGRAM_GRAPH_URL });
  return original.get(c)!;
}

/** Coloca na config o Instagram ligado à Página (token da Página, na graph.facebook.com). Chamado ao subir e a cada mudança. */
export async function aplicarConexaoMeta(db: Db, c: Config, cofre: Cofre) {
  const b = base(c);
  if (b.igDoServidor) return;
  const x = await lerJson<ConexaoMeta>(db, CHAVE_CONEXAO).catch(() => null);
  if (x?.igId) {
    try {
      c.INSTAGRAM_TOKEN = cofre.decifrar(x.paginaToken);
      c.INSTAGRAM_CONTA_ID = x.igId;
      c.INSTAGRAM_GRAPH_URL = GRAPH_FACEBOOK; // A CONFIRMAR: os mesmos caminhos (/{ig}/insights, /media) valem na graph.facebook.com
      return;
    } catch { /* cofre trocado: fica desconectado */ }
  }
  c.INSTAGRAM_TOKEN = undefined;
  c.INSTAGRAM_CONTA_ID = undefined;
  c.INSTAGRAM_GRAPH_URL = b.graphUrl;
}

/** Token e id da Página do Facebook conectada (para a leitura diária). */
export async function paginaConectada(db: Db, cofre: Cofre): Promise<{ id: string; nome: string; token: string } | null> {
  const x = await lerJson<ConexaoMeta>(db, CHAVE_CONEXAO);
  if (!x) return null;
  try { return { id: x.paginaId, nome: x.paginaNome, token: cofre.decifrar(x.paginaToken) }; } catch { return null; }
}

// ------------------------------------------------------------------ Estado para a tela

const escolhas = new Map<string, { paginas: PaginaMeta[]; expira: number }>();

export async function estadoMeta(db: Db, c: Config, usuarioId: string) {
  const app = await lerJson<AppMeta>(db, CHAVE_APP);
  const x = await lerJson<ConexaoMeta>(db, CHAVE_CONEXAO);
  const e = escolhas.get(usuarioId);
  return {
    app: app ? { appId: app.appId, nome: app.nome } : null,
    retorno: urlRetornoMeta(c),
    conectado: x ? { pagina: x.paginaNome, instagram: x.igUsuario, instagramLigado: !!x.igId, conectadoEm: x.conectadoEm } : null,
    instagramPeloServidor: base(c).igDoServidor,
    escolher: e && e.expira > Date.now() ? e.paginas.map((p) => ({ id: p.id, nome: p.nome, instagram: p.igUsuario })) : null,
  };
}

// ------------------------------------------------------------------ Passo 1: o app da Meta

export async function salvarAppMeta(db: Db, cofre: Cofre, appId: string, segredo: string, usuarioId: string) {
  const id = appId.trim();
  const seg = segredo.replace(/\s+/g, "");
  if (!/^\d{6,25}$/.test(id)) throw new ErroHttp(400, "APP_ID_INVALIDO", "O ID do app tem só números (fica no topo do painel do app na Meta).");
  if (!/^[0-9a-f]{20,64}$/i.test(seg)) throw new ErroHttp(400, "SEGREDO_INVALIDO", "A chave secreta do app tem letras e números (em Configurações do app > Básico, botão \"Mostrar\").");
  // Confere o par na Meta com o token de app (id|segredo). A CONFIRMAR: campo `name` em /{app-id}.
  const r = await getMeta<{ name?: unknown }>(`/${id}`, { fields: "name" }, `${id}|${seg}`);
  if (!r.ok) throw new ErroHttp(400, "APP_RECUSADO", r.status === 0 ? "Não consegui falar com a Meta agora. Tente de novo." : "A Meta não aceitou esse ID e chave secreta. Confira os dois no painel do app (Configurações > Básico).");
  const nome = typeof r.dados?.name === "string" ? r.dados.name.slice(0, 80) : null;
  await gravarJson(db, CHAVE_APP, { appId: id, nome, segredo: cofre.cifrar(seg) } satisfies AppMeta, usuarioId);
  return { appId: id, nome };
}

async function appMeta(db: Db, cofre: Cofre) {
  const a = await lerJson<AppMeta>(db, CHAVE_APP);
  if (!a) throw new ErroHttp(400, "META_SEM_APP", "Primeiro informe o ID do app e a chave secreta (passo 1).");
  return { appId: a.appId, segredo: cofre.decifrar(a.segredo) };
}

// ------------------------------------------------------------------ Passo 2: "Conectar com Facebook" (OAuth)

const estados = new Map<string, { usuarioId: string; expira: number }>();

export async function urlConectarMeta(db: Db, c: Config, cofre: Cofre, usuarioId: string) {
  const { appId } = await appMeta(db, cofre);
  const retorno = urlRetornoMeta(c);
  if (!retorno) throw new ErroHttp(400, "SEM_URL_PUBLICA", "O endereço público do sistema não está configurado no servidor.");
  for (const [k, v] of estados) if (v.expira < Date.now()) estados.delete(k);
  const state = randomBytes(24).toString("hex");
  estados.set(state, { usuarioId, expira: Date.now() + 10 * 60_000 });
  const q = new URLSearchParams({ client_id: appId, redirect_uri: retorno, state, response_type: "code", scope: ESCOPOS_META.join(",") });
  return `https://www.facebook.com/${VERSAO_META}/dialog/oauth?${q}`;
}

/**
 * Volta do Facebook: troca o código por token longo, lista as Páginas e conecta (uma Página) ou pede para escolher (várias).
 * A volta chega SEM o cookie de login (ele é SameSite=strict e a navegação vem do facebook.com): quem pediu é identificado pelo
 * `state` (aleatório, de uso único, 10 minutos, criado por quem tem marketing:gerenciar ao clicar em Conectar).
 */
export async function concluirConexaoMeta(db: Db, c: Config, cofre: Cofre, codigo: string, state: string): Promise<{ resultado: "conectado" | "escolher"; usuarioId: string }> {
  const e = estados.get(state);
  estados.delete(state);
  if (!e || e.expira < Date.now()) throw new ErroHttp(400, "META_ESTADO_INVALIDO", "A autorização expirou ou não foi pedida por você. Clique em Conectar de novo.");
  const usuarioId = e.usuarioId;
  const { appId, segredo } = await appMeta(db, cofre);
  const curto = await getMeta<{ access_token?: string }>("/oauth/access_token", { client_id: appId, client_secret: segredo, redirect_uri: urlRetornoMeta(c)!, code: codigo });
  if (!curto.ok || !curto.dados?.access_token) throw new ErroHttp(502, "META_RECUSOU", "O Facebook não devolveu a autorização. Tente de novo.");
  const longo = await getMeta<{ access_token?: string }>("/oauth/access_token", { grant_type: "fb_exchange_token", client_id: appId, client_secret: segredo, fb_exchange_token: curto.dados.access_token });
  const tokenUsuario = longo.dados?.access_token ?? curto.dados.access_token;
  // A CONFIRMAR: campos de /me/accounts e instagram_business_account{id,username}.
  const contas = await getMeta<{ data?: Array<{ id?: string; name?: string; access_token?: string; instagram_business_account?: { id?: string; username?: string } }> }>(
    "/me/accounts", { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "50" }, tokenUsuario);
  const paginas: PaginaMeta[] = (contas.dados?.data ?? []).filter((p) => p.id && p.access_token).map((p) => ({
    id: p.id!, nome: (p.name ?? "Página").slice(0, 120), token: p.access_token!, igId: p.instagram_business_account?.id ?? null, igUsuario: p.instagram_business_account?.username ?? null,
  }));
  if (!paginas.length) throw new ErroHttp(400, "META_SEM_PAGINA", "Esse Facebook não administra nenhuma Página (ou a Página não foi marcada na autorização).");
  if (paginas.length === 1) { await gravarPagina(db, c, cofre, paginas[0]!, usuarioId); return { resultado: "conectado", usuarioId }; }
  escolhas.set(usuarioId, { paginas, expira: Date.now() + 15 * 60_000 });
  return { resultado: "escolher", usuarioId };
}

export async function escolherPaginaMeta(db: Db, c: Config, cofre: Cofre, usuarioId: string, paginaId: string) {
  const e = escolhas.get(usuarioId);
  const p = e && e.expira > Date.now() ? e.paginas.find((x) => x.id === paginaId) : undefined;
  if (!p) throw new ErroHttp(400, "META_ESCOLHA_EXPIRADA", "A lista de Páginas expirou. Clique em Conectar com Facebook de novo.");
  escolhas.delete(usuarioId);
  await gravarPagina(db, c, cofre, p, usuarioId);
  return { pagina: p.nome, instagram: p.igUsuario };
}

async function gravarPagina(db: Db, c: Config, cofre: Cofre, p: PaginaMeta, usuarioId: string) {
  await gravarJson(db, CHAVE_CONEXAO, {
    paginaId: p.id, paginaNome: p.nome, paginaToken: cofre.cifrar(p.token), igId: p.igId, igUsuario: p.igUsuario, conectadoEm: new Date().toISOString(), conectadoPor: usuarioId,
  } satisfies ConexaoMeta, usuarioId);
  await aplicarConexaoMeta(db, c, cofre);
}

export async function desconectarMeta(db: Db, c: Config, cofre: Cofre) {
  await gravarJson(db, CHAVE_CONEXAO, null, null);
  await aplicarConexaoMeta(db, c, cofre);
}
