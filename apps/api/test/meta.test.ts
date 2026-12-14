import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { criarDb } from "../src/db/cliente.js";
import { configuracoes, fbMetricasDia, fbPosts, igMetricasDia } from "../src/db/schema.js";
import { Cofre } from "../src/seguranca/cripto.js";
import { definirBuscaMeta } from "../src/servicos/meta/conexao.js";
import { CHAVE, Cliente, DATABASE_URL, prepararBanco, subirApp } from "./ajuda.js";

/** Conexão com a Meta pela tela ("Conectar com Facebook") e leitura da Página. Meta falsa, dados fictícios. */
const APP_ID = "123456789012345";
const SEGREDO = "0123456789abcdef0123456789abcdef";
const PAGINA = "100000000000001";
const OUTRA = "100000000000002";
const IG = "17841400000000099";
let paginasDoUsuario: Array<Record<string, unknown>> = [];
const chamadas: string[] = [];
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

const falso = (async (entrada: string | URL, init?: RequestInit) => {
  const u = new URL(String(entrada));
  const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "");
  chamadas.push(`${u.host}${u.pathname}`);
  if (u.host !== "graph.facebook.com") return json({ error: { code: 1 } }, 404);
  const caminho = u.pathname.replace(/^\/v\d+\.\d+/, "");
  if (caminho === `/${APP_ID}`) return auth === `Bearer ${APP_ID}|${SEGREDO}` ? json({ name: "Bybus Gestão (fictício)", id: APP_ID }) : json({ error: { code: 190 } }, 400);
  if (caminho === "/oauth/access_token") {
    if (u.searchParams.get("client_secret") !== SEGREDO) return json({ error: { code: 1 } }, 400);
    if (u.searchParams.get("code")) return u.searchParams.get("code") === "codigo-bom" ? json({ access_token: "curto-ficticio" }) : json({ error: { code: 100 } }, 400);
    return json({ access_token: "longo-ficticio" });
  }
  if (caminho === "/me/accounts") return auth === "Bearer longo-ficticio" ? json({ data: paginasDoUsuario }) : json({ error: { code: 190 } }, 401);
  // a partir daqui, só com o token da Página
  if (auth !== "Bearer token-pagina-ficticio") return json({ error: { code: 190 } }, 401);
  if (caminho === `/${PAGINA}`) return json({ followers_count: 5321 });
  if (caminho === `/${PAGINA}/insights`) return json({ data: [{ name: "page_impressions_unique", values: [{ value: 900 }] }, { name: "page_post_engagements", values: [{ value: 77 }] }] });
  if (caminho === `/${PAGINA}/posts`) return json({ data: [
    { id: `${PAGINA}_1`, message: "Pôr do sol na Beira-Mar (fictício)", created_time: "2026-12-13T21:00:00+0000", permalink_url: "https://facebook.example/p/1", shares: { count: 4 }, reactions: { summary: { total_count: 120 } }, comments: { summary: { total_count: 9 } } },
    { id: `${PAGINA}_2`, message: "Roteiro de domingo (fictício)", created_time: "2026-12-12T14:00:00+0000", reactions: { summary: { total_count: 10 } }, comments: { summary: { total_count: 1 } } },
  ] });
  // Instagram ligado à Página, lido pela graph.facebook.com com o token da Página
  if (caminho === `/${IG}`) return json({ id: IG, username: "bybus_ficticio", followers_count: 8800, media_count: 0 });
  if (caminho === `/${IG}/insights`) return json({ data: [{ name: "reach", total_value: { value: 300 } }] });
  if (caminho === `/${IG}/media`) return json({ data: [] });
  return json({ error: { code: 100 } }, 404);
}) as unknown as typeof fetch;

let app: FastifyInstance;
let fechar: () => Promise<void>;
let semUrl: { app: FastifyInstance; fechar: () => Promise<void> };
const { db, pool } = criarDb(DATABASE_URL);
const cofre = new Cofre(CHAVE);

async function logado(a: FastifyInstance, email = "admin@bybus.test") {
  const c = new Cliente(a);
  expect((await c.login(email)).statusCode).toBe(200);
  return c;
}
const pagina = (id: string, nome: string, ig?: { id: string; username: string }) => ({ id, name: nome, access_token: "token-pagina-ficticio", ...(ig ? { instagram_business_account: ig } : {}) });
async function conectar(c: Cliente, codigo = "codigo-bom") {
  const { url } = (await c.req("GET", "/api/marketing/meta/conectar")).json();
  const state = new URL(url).searchParams.get("state")!;
  // a volta do Facebook chega sem o cookie de login
  return app.inject({ method: "GET", url: `/api/marketing/meta/retorno?code=${codigo}&state=${state}` });
}

beforeAll(async () => {
  await prepararBanco();
  ({ app, fechar } = await subirApp({ URL_PUBLICA: "https://gestao.exemplo.test", INSTAGRAM_ENVIO_REAL: "true" }));
  semUrl = await subirApp();
  definirBuscaMeta(falso);
  vi.stubGlobal("fetch", falso);
});
afterAll(async () => { definirBuscaMeta(null); vi.unstubAllGlobals(); await fechar(); await semUrl.fechar(); await pool.end(); });

describe("conexão com a Meta (Facebook + Instagram)", () => {
  it("passo 1: confere o ID e a chave secreta na Meta e guarda a chave cifrada", async () => {
    const admin = await logado(app);
    const inicio = (await admin.req("GET", "/api/marketing/meta/conexao")).json();
    expect(inicio).toMatchObject({ app: null, conectado: null, retorno: "https://gestao.exemplo.test/api/marketing/meta/retorno", escolher: null });
    expect((await admin.req("GET", "/api/marketing/meta/conectar")).json().codigo).toBe("META_SEM_APP");
    expect((await admin.req("PUT", "/api/marketing/meta/app", { appId: "abc", segredo: SEGREDO })).json().codigo).toBe("APP_ID_INVALIDO");
    expect((await admin.req("PUT", "/api/marketing/meta/app", { appId: APP_ID, segredo: "nao-hex!" })).json().codigo).toBe("SEGREDO_INVALIDO");
    expect((await admin.req("PUT", "/api/marketing/meta/app", { appId: APP_ID, segredo: "f".repeat(32) })).json().codigo).toBe("APP_RECUSADO");
    const ok = await admin.req("PUT", "/api/marketing/meta/app", { appId: ` ${APP_ID} `, segredo: SEGREDO });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ appId: APP_ID, nome: "Bybus Gestão (fictício)" });
    const [g] = await db.select().from(configuracoes).where(eq(configuracoes.chave, "meta.app"));
    expect(g!.valor).not.toContain(SEGREDO);
    expect(cofre.decifrar(JSON.parse(g!.valor).segredo)).toBe(SEGREDO);
    const estado = (await admin.req("GET", "/api/marketing/meta/conexao")).json();
    expect(JSON.stringify(estado)).not.toContain(SEGREDO);
    expect(estado.app).toEqual({ appId: APP_ID, nome: "Bybus Gestão (fictício)" });
  });

  it("sem endereço público no servidor não dá para conectar", async () => {
    const admin = await logado(semUrl.app);
    expect((await admin.req("PUT", "/api/marketing/meta/app", { appId: APP_ID, segredo: SEGREDO })).statusCode).toBe(200);
    expect((await admin.req("GET", "/api/marketing/meta/conectar")).json().codigo).toBe("SEM_URL_PUBLICA");
  });

  it("quem não gerencia o Marketing não vê nem conecta", async () => {
    const leitor = await logado(app, "guia@bybus.test");
    expect((await leitor.req("GET", "/api/marketing/meta/conexao")).statusCode).toBe(403);
    expect((await leitor.req("GET", "/api/marketing/meta/conectar")).statusCode).toBe(403);
  });

  it("volta do Facebook: cancelado, state inventado e código recusado não conectam", async () => {
    const admin = await logado(app);
    expect((await app.inject({ method: "GET", url: "/api/marketing/meta/retorno?error=access_denied" })).headers.location).toBe("/marketing/facebook?meta=cancelado");
    expect((await app.inject({ method: "GET", url: "/api/marketing/meta/retorno?code=codigo-bom&state=inventado" })).headers.location).toBe("/marketing/facebook?meta=erro&codigo=META_ESTADO_INVALIDO");
    expect((await conectar(admin, "codigo-ruim")).headers.location).toBe("/marketing/facebook?meta=erro&codigo=META_RECUSOU");
    paginasDoUsuario = [];
    expect((await conectar(admin)).headers.location).toBe("/marketing/facebook?meta=erro&codigo=META_SEM_PAGINA");
    expect((await admin.req("GET", "/api/marketing/meta/conexao")).json().conectado).toBeNull();
  });

  it("o mesmo state não serve duas vezes", async () => {
    const admin = await logado(app);
    paginasDoUsuario = [pagina(PAGINA, "By Bus Turismo (fictícia)")];
    const { url } = (await admin.req("GET", "/api/marketing/meta/conectar")).json();
    const u = new URL(url);
    expect(u.origin + u.pathname).toMatch(/^https:\/\/www\.facebook\.com\/v\d+\.\d+\/dialog\/oauth$/);
    expect(u.searchParams.get("client_id")).toBe(APP_ID);
    expect(u.searchParams.get("redirect_uri")).toBe("https://gestao.exemplo.test/api/marketing/meta/retorno");
    const state = u.searchParams.get("state")!;
    expect((await app.inject({ method: "GET", url: `/api/marketing/meta/retorno?code=codigo-bom&state=${state}` })).headers.location).toBe("/marketing/facebook?meta=conectado");
    expect((await app.inject({ method: "GET", url: `/api/marketing/meta/retorno?code=codigo-bom&state=${state}` })).headers.location).toBe("/marketing/facebook?meta=erro&codigo=META_ESTADO_INVALIDO");
    await admin.req("DELETE", "/api/marketing/meta/conexao");
  });

  it("várias Páginas: escolhe uma; o Instagram ligado passa a ser lido pela Página; desconectar desliga", async () => {
    const admin = await logado(app);
    paginasDoUsuario = [pagina(OUTRA, "Outra Página (fictícia)"), pagina(PAGINA, "By Bus Turismo (fictícia)", { id: IG, username: "bybus_ficticio" })];
    expect((await conectar(admin)).headers.location).toBe("/marketing/facebook?meta=escolher");
    const e = (await admin.req("GET", "/api/marketing/meta/conexao")).json();
    expect(e.conectado).toBeNull();
    expect(e.escolher).toEqual([{ id: OUTRA, nome: "Outra Página (fictícia)", instagram: null }, { id: PAGINA, nome: "By Bus Turismo (fictícia)", instagram: "bybus_ficticio" }]);
    expect(JSON.stringify(e)).not.toContain("token-pagina-ficticio");
    expect((await admin.req("POST", "/api/marketing/meta/pagina", { paginaId: "999999" })).json().codigo).toBe("META_ESCOLHA_EXPIRADA");
    const escolheu = await admin.req("POST", "/api/marketing/meta/pagina", { paginaId: PAGINA });
    expect(escolheu.statusCode, escolheu.body).toBe(200);
    expect(escolheu.json()).toEqual({ pagina: "By Bus Turismo (fictícia)", instagram: "bybus_ficticio" });
    const [g] = await db.select().from(configuracoes).where(eq(configuracoes.chave, "meta.conexao"));
    expect(g!.valor).not.toContain("token-pagina-ficticio");
    expect((await admin.req("GET", "/api/marketing/meta/conexao")).json().conectado).toMatchObject({ pagina: "By Bus Turismo (fictícia)", instagram: "bybus_ficticio", instagramLigado: true });
    // a tela do Instagram passa a dizer "conectado"
    expect((await admin.req("GET", "/api/marketing/instagram")).json().modo).toMatchObject({ conectado: true });

    // leitura: Página do Facebook + Instagram
    chamadas.length = 0;
    const r = await admin.req("POST", "/api/marketing/facebook/atualizar");
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().facebook).toMatchObject({ executou: true, dias: 2, posts: 2, falhas: [] });
    expect(r.json().instagram).toMatchObject({ executou: true });
    expect(chamadas).toContain(`graph.facebook.com/v23.0/${IG}`);
    expect((await db.select().from(fbPosts)).length).toBe(2);
    expect((await db.select().from(fbMetricasDia)).some((d) => d.seguidores === 5321)).toBe(true);
    expect((await db.select().from(igMetricasDia)).some((d) => d.seguidores === 8800)).toBe(true);
    // ler de novo não duplica
    await admin.req("POST", "/api/marketing/facebook/atualizar");
    expect((await db.select().from(fbPosts)).length).toBe(2);

    const v = (await admin.req("GET", "/api/marketing/facebook?de=2026-12-01&ate=2026-12-31")).json();
    expect(v.modo).toEqual({ conectado: true, real: true, pagina: "By Bus Turismo (fictícia)" });
    expect(v.resumo).toMatchObject({ posts: 2, engajamento: 120 + 9 + 4 + 10 + 1 });
    expect(v.ranking[0]).toMatchObject({ texto: "Pôr do sol na Beira-Mar (fictício)", reacoes: 120, comentarios: 9, compartilhamentos: 4 });
    expect((await admin.req("GET", "/api/marketing/facebook?de=2026-12-31&ate=2026-12-01")).json().codigo).toBe("PERIODO_INVALIDO");

    expect((await admin.req("DELETE", "/api/marketing/meta/conexao")).statusCode).toBe(200);
    expect((await admin.req("GET", "/api/marketing/meta/conexao")).json().conectado).toBeNull();
    expect((await admin.req("GET", "/api/marketing/instagram")).json().modo).toMatchObject({ conectado: false });
    expect((await admin.req("POST", "/api/marketing/facebook/atualizar")).json().facebook).toMatchObject({ executou: false, motivo: "DESCONECTADO" });
  });
});
