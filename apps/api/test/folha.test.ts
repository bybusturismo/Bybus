import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { criarDb } from "../src/db/cliente.js";
import { Cliente, DATABASE_URL, prepararBanco, subirApp } from "./ajuda.js";

/** Financeiro → Folha de pagamento (dono, 19/12/2026). Dados fictícios. */
let app: FastifyInstance;
let fechar: () => Promise<void>;
let admin: Cliente;
const { pool } = criarDb(DATABASE_URL);

async function novoUsuario(perfil: string, permissoes: string[], email: string) {
  expect((await admin.req("POST", "/api/perfis", { codigo: perfil, nome: perfil, permissoes })).statusCode).toBe(200);
  const un = (await admin.req("GET", "/api/unidades")).json() as Array<{ id: string }>;
  const { senhaTemporaria } = (await admin.req("POST", "/api/usuarios", { nome: `Usuário ${perfil}`, email, perfil, unidadeIds: un.map((u) => u.id) })).json();
  const c = new Cliente(app);
  await c.login(email, senhaTemporaria);
  await c.req("POST", "/api/auth/senha", { senhaAtual: senhaTemporaria, novaSenha: "FolhaTeste123456" });
  return c;
}

beforeAll(async () => {
  await prepararBanco();
  ({ app, fechar } = await subirApp());
  admin = new Cliente(app);
  expect((await admin.login("admin@bybus.test")).statusCode).toBe(200);
});
afterAll(async () => { await fechar(); await pool.end(); });

describe("folha de pagamento", () => {
  it("lança, calcula líquido e custo, edita, copia para o mês seguinte e exclui; auditoria sem valores", async () => {
    const p = (await admin.req("POST", "/api/pessoas", { nome: "Colaboradora Fictícia", papeis: ["COLABORADOR"] })).json();
    const vazio = (await admin.req("GET", "/api/financeiro/folha?competencia=2026-11")).json();
    expect(vazio.linhas).toEqual([]);
    expect(vazio.disponiveis.map((x: { nome: string }) => x.nome)).toContain("Colaboradora Fictícia");

    const r = await admin.req("POST", "/api/financeiro/folha", { competencia: "2026-11", pessoaId: p.id, valores: { salario: 200000, horasExtras: 15000, valeTransporte: 22000, inss: 18000, impostoRenda: 5000, vale: 10000, fgts: 17200 } });
    expect(r.statusCode, r.body).toBe(200);
    expect((await admin.req("POST", "/api/financeiro/folha", { competencia: "2026-11", pessoaId: p.id })).json().codigo).toBe("JA_NA_FOLHA");
    expect((await admin.req("POST", "/api/financeiro/folha", { competencia: "2026-11", pessoaId: p.id, valores: { bonusInventado: 1 } })).statusCode).toBe(400);
    expect((await admin.req("POST", "/api/financeiro/folha", { competencia: "2026-13", pessoaId: p.id })).statusCode).toBe(400);

    const nov = (await admin.req("GET", "/api/financeiro/folha?competencia=2026-11")).json();
    expect(nov.linhas[0]).toMatchObject({ nome: "Colaboradora Fictícia", funcao: "Colaborador", totais: { proventos: 237000, descontos: 33000, liquido: 204000, custoEmpresa: 254200 } });
    expect(nov.totais).toMatchObject({ liquido: 204000, custoEmpresa: 254200 });
    expect(nov.disponiveis.map((x: { nome: string }) => x.nome)).not.toContain("Colaboradora Fictícia");

    const id = nov.linhas[0].id;
    expect((await admin.req("PUT", `/api/financeiro/folha/${id}`, { funcao: "Recepcionista", valores: { salario: 210000, anuenio: 4000, premio: 30000 } })).statusCode).toBe(200);
    const ed = (await admin.req("GET", "/api/financeiro/folha?competencia=2026-11")).json().linhas[0];
    expect(ed).toMatchObject({ funcao: "Recepcionista", valores: { salario: 210000, anuenio: 4000, premio: 30000 }, totais: { liquido: 244000 } });

    // dezembro: copia o mês anterior com os valores fixos; o prêmio (variável) começa zerado
    const dez0 = (await admin.req("GET", "/api/financeiro/folha?competencia=2026-12")).json();
    expect(dez0.temMesAnterior).toBe(true);
    expect((await admin.req("POST", "/api/financeiro/folha/copiar", { competencia: "2026-12" })).json()).toEqual({ copiadas: 1 });
    expect((await admin.req("POST", "/api/financeiro/folha/copiar", { competencia: "2026-12" })).json()).toEqual({ copiadas: 0 });
    expect((await admin.req("GET", "/api/financeiro/folha?competencia=2026-12")).json().linhas[0]).toMatchObject({ funcao: "Recepcionista", valores: { salario: 210000, anuenio: 4000 } });
    expect((await admin.req("GET", "/api/financeiro/folha?competencia=2026-12")).json().linhas[0].valores.premio).toBeUndefined();
    expect((await admin.req("POST", "/api/financeiro/folha/copiar", { competencia: "2026-01" })).json().codigo).toBe("SEM_MES_ANTERIOR");

    expect((await admin.req("DELETE", `/api/financeiro/folha/${id}`)).statusCode).toBe(200);
    expect((await admin.req("GET", "/api/financeiro/folha?competencia=2026-11")).json().linhas).toEqual([]);

    const aud = await pool.query("select acao, dados::text from auditoria where acao like 'FOLHA_%'");
    expect(aud.rows.map((x) => x.acao)).toEqual(expect.arrayContaining(["FOLHA_LINHA_CRIADA", "FOLHA_LINHA_EDITADA", "FOLHA_MES_COPIADO", "FOLHA_LINHA_EXCLUIDA"]));
    expect(aud.rows.map((x) => x.dados).join(" ")).not.toMatch(/210000|200000|salario/);
  });

  it("só vê quem tem folha:ver; só lança quem tem folha:gerenciar; quem só vê o Financeiro não vê salários", async () => {
    const fin = await novoUsuario("FIN_SEM_FOLHA", ["financeiro:ver", "financeiro:gerenciar"], "fin.sem.folha@bybus.test");
    expect((await fin.req("GET", "/api/financeiro/folha?competencia=2026-11")).statusCode).toBe(403);
    const leitor = await novoUsuario("FOLHA_LEITOR", ["financeiro:ver", "folha:ver"], "folha.leitor@bybus.test");
    expect((await leitor.req("GET", "/api/financeiro/folha?competencia=2026-11")).statusCode).toBe(200);
    const p = (await admin.req("POST", "/api/pessoas", { nome: "Motorista Fictício", papeis: ["MOTORISTA"] })).json();
    expect((await leitor.req("POST", "/api/financeiro/folha", { competencia: "2026-11", pessoaId: p.id })).statusCode).toBe(403);
  });
});
