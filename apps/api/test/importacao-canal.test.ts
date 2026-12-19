import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReservaImportada } from "@bybus/core";
import { criarDb } from "../src/db/cliente.js";
import { Cofre } from "../src/seguranca/cripto.js";
import { importarReservas, USUARIO_INTEGRACAO } from "../src/servicos/importacao.js";
import { CHAVE, DATABASE_URL, prepararBanco } from "./ajuda.js";

/**
 * 19/12/2026 (dono): "editamos na Paytour e a lista não atualiza; quando atualiza é só alguma coisa" e
 * "as reservas do Tripadvisor ainda não entram sozinhas" (e-mail da Bókun + cópia manual na Paytour não podem duplicar).
 * Dados fictícios.
 */
const { db, pool } = criarDb(DATABASE_URL);
const cofre = new Cofre(CHAVE);
const PRODUTO = "165696P2 - Floripa City Tour by Bus - Whole Island";

const reserva = (x: Partial<ReservaImportada> & Pick<ReservaImportada, "codigoExterno" | "data">): ReservaImportada => ({
  canal: "PAYTOUR", referencias: [], horario: "08:00", produto: PRODUTO, contatoNome: "Titular Fictício", contatoTelefone: null, contatoEmail: null,
  pontoEmbarqueTexto: null, cancelada: false, observacoes: null, avisos: [],
  passageiros: [{ nome: "Titular Fictício", categoria: "ADULTO", documentoTipo: null, documento: null }, { nome: "", categoria: "ADULTO", documentoTipo: null, documento: null }],
  ...x,
});
const importar = (itens: ReservaImportada[]) => importarReservas(db, cofre, itens, { confirmar: true, origem: "TESTE", usuario: USUARIO_INTEGRACAO, anonimizar: false });
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows as T[];
const pax = (codigo: string) => q<{ nome: string; categoria: string }>("select p.nome, p.categoria from passageiros p join reservas r on r.id = p.reserva_id where r.codigo_externo = $1 order by p.seq", [codigo]);
const res = async (codigo: string) => (await q<{ contato_nome: string; contato_telefone: string | null; observacoes: string | null; status: string; referencias: string[] }>(
  "select contato_nome, contato_telefone, observacoes, status, referencias from reservas where codigo_externo = $1", [codigo]))[0];

beforeAll(async () => { await prepararBanco(); });
afterAll(async () => { await pool.end(); });

describe("edições feitas no canal chegam à lista", () => {
  it("nome do titular, telefone, observação, nomes e quantidade de passageiros mudados na Paytour", async () => {
    await importar([reserva({ codigoExterno: "PAYTOUR-9001", data: "2030-02-10", observacoes: "Obs 1" })]);
    // a equipe (ou o cliente pelo link) preenche o 2º nome no sistema
    await pool.query("update passageiros set nome = 'Acompanhante Preenchido' where nome = '' and reserva_id = (select id from reservas where codigo_externo = 'PAYTOUR-9001')");
    // na Paytour: muda titular, telefone, observação, o nome do 1º passageiro e acrescenta uma criança
    const r = await importar([reserva({
      codigoExterno: "PAYTOUR-9001", data: "2030-02-10", contatoNome: "Titular Corrigido", contatoTelefone: "+55 48 90000-0001", observacoes: "Obs 2",
      passageiros: [
        { nome: "Titular Corrigido", categoria: "ADULTO", documentoTipo: null, documento: null },
        { nome: "", categoria: "ADULTO", documentoTipo: null, documento: null },
        { nome: "", categoria: "INFANTIL", documentoTipo: null, documento: null },
      ],
    })]);
    expect(r.resumo.ATUALIZAR).toBe(1);
    expect(await res("PAYTOUR-9001")).toMatchObject({ contato_nome: "Titular Corrigido", contato_telefone: "+55 48 90000-0001", observacoes: "Obs 2" });
    expect(await pax("PAYTOUR-9001")).toEqual([
      { nome: "Titular Corrigido", categoria: "ADULTO" }, { nome: "Acompanhante Preenchido", categoria: "ADULTO" }, { nome: "", categoria: "INFANTIL" },
    ]);
    // Ajuste feito só no sistema e que o canal não mexeu fica (o canal repete a mesma leitura).
    await pool.query("update reservas set contato_nome = 'Ajustado no Sistema' where codigo_externo = 'PAYTOUR-9001'");
    await importar([reserva({
      codigoExterno: "PAYTOUR-9001", data: "2030-02-10", contatoNome: "Titular Corrigido", contatoTelefone: "+55 48 90000-0001", observacoes: "Obs 2",
      passageiros: [
        { nome: "Titular Corrigido", categoria: "ADULTO", documentoTipo: null, documento: null },
        { nome: "", categoria: "ADULTO", documentoTipo: null, documento: null },
        { nome: "", categoria: "INFANTIL", documentoTipo: null, documento: null },
      ],
    })]);
    expect((await res("PAYTOUR-9001"))!.contato_nome).toBe("Ajustado no Sistema");
    expect(await pax("PAYTOUR-9001")).toHaveLength(3);
  });

  it("passageiro tirado no canal sai da lista, menos quem já embarcou", async () => {
    const tres = [
      { nome: "A Fictício", categoria: "ADULTO" as const, documentoTipo: null, documento: null },
      { nome: "B Fictício", categoria: "ADULTO" as const, documentoTipo: null, documento: null },
      { nome: "C Fictício", categoria: "ADULTO" as const, documentoTipo: null, documento: null },
    ];
    await importar([reserva({ codigoExterno: "PAYTOUR-9002", data: "2030-02-11", passageiros: tres })]);
    const r = await importar([reserva({ codigoExterno: "PAYTOUR-9002", data: "2030-02-11", passageiros: tres.slice(0, 2) })]);
    expect(r.resumo.ATUALIZAR).toBe(1);
    expect((await pax("PAYTOUR-9002")).map((p) => p.nome)).toEqual(["A Fictício", "B Fictício"]);
    await pool.query("update passageiros set embarque = 'EMBARCOU' where nome = 'B Fictício'");
    const r2 = await importar([reserva({ codigoExterno: "PAYTOUR-9002", data: "2030-02-11", passageiros: tres.slice(0, 1) })]);
    expect(r2.previa[0]!.avisos.join(" ")).toMatch(/já tem embarque marcado/);
    expect((await pax("PAYTOUR-9002")).map((p) => p.nome)).toEqual(["A Fictício", "B Fictício"]);
  });

  it("reserva de antes desta versão (sem leitura guardada): só completa, não tira ninguém", async () => {
    await importar([reserva({ codigoExterno: "PAYTOUR-9003", data: "2030-02-12" })]);
    await pool.query("update reservas set ultimo_canal = null where codigo_externo = 'PAYTOUR-9003'");
    await importar([reserva({ codigoExterno: "PAYTOUR-9003", data: "2030-02-12", passageiros: [{ nome: "Titular Fictício", categoria: "SENIOR", documentoTipo: null, documento: null }] })]);
    expect(await pax("PAYTOUR-9003")).toEqual([{ nome: "Titular Fictício", categoria: "SENIOR" }, { nome: "", categoria: "ADULTO" }]);
  });
});

describe("Viator: e-mail da Bókun + cópia manual na Paytour não duplicam", () => {
  const doEmail = (x: Partial<ReservaImportada> = {}) => reserva({ canal: "VIATOR", codigoExterno: "VIA-555000111", data: "2030-03-01", contatoNome: "Wilson Carla", pagamento: "PAGO", ...x, referencias: x.referencias ?? [`BR-${x.codigoExterno ?? "VIA-555000111"}`] });
  const copia = (x: Partial<ReservaImportada> = {}) => reserva({ canal: "VIATOR", codigoExterno: "PAYTOUR-7001", data: "2030-03-01", contatoNome: "carla wilson", ...x });

  it("e-mail primeiro, cópia depois: a cópia é ligada e não aparece de novo; o cancelamento por qualquer caminho vale", async () => {
    expect((await importar([doEmail()])).resumo.CRIAR).toBe(1);
    const r = await importar([copia()]);
    expect(r.resumo).toMatchObject({ CRIAR: 0, IGNORAR: 1 });
    expect(r.previa[0]!.avisos.join(" ")).toMatch(/não duplicada/);
    expect((await res("VIA-555000111"))!.referencias).toContain("PAYTOUR-7001");
    expect(await q("select 1 from reservas where codigo_externo = 'PAYTOUR-7001'")).toHaveLength(0);
    // a Paytour relê a cópia (ex.: revisão de hora em hora): continua sem duplicar
    expect((await importar([copia({ contatoNome: "Outro Nome" })])).resumo).toMatchObject({ CRIAR: 0, ATUALIZAR: 0, IGNORAR: 1 });
    expect((await res("VIA-555000111"))!.contato_nome).toBe("Wilson Carla");
    // equipe cancela a cópia na Paytour → a reserva sai da lista
    expect((await importar([copia({ cancelada: true })])).resumo.CANCELAR).toBe(1);
    expect((await res("VIA-555000111"))!.status).toBe("CANCELADA");
  });

  it("cópia primeiro, e-mail depois: o e-mail é ligado à cópia; o cancelamento da Bókun cancela", async () => {
    await importar([copia({ codigoExterno: "PAYTOUR-7002", data: "2030-03-02" })]);
    const r = await importar([doEmail({ codigoExterno: "VIA-555000222", data: "2030-03-02" })]);
    expect(r.resumo).toMatchObject({ CRIAR: 0, IGNORAR: 1 });
    expect(await q("select 1 from reservas where codigo_externo = 'VIA-555000222'")).toHaveLength(0);
    expect((await importar([doEmail({ codigoExterno: "VIA-555000222", data: "2030-03-02", cancelada: true })])).resumo.CANCELAR).toBe(1);
    expect((await res("PAYTOUR-7002"))!.status).toBe("CANCELADA");
  });

  it("em dúvida não liga: quantidade diferente, outro dia ou dois titulares iguais continuam separados", async () => {
    await importar([doEmail({ codigoExterno: "VIA-555000333", data: "2030-03-03" })]);
    await importar([copia({ codigoExterno: "PAYTOUR-7003", data: "2030-03-03", passageiros: [{ nome: "x", categoria: "ADULTO", documentoTipo: null, documento: null }] })]);
    expect(await q("select 1 from reservas where codigo_externo = 'PAYTOUR-7003'")).toHaveLength(1);
    await importar([copia({ codigoExterno: "PAYTOUR-7004", data: "2030-03-04" })]);
    expect(await q("select 1 from reservas where codigo_externo = 'PAYTOUR-7004'")).toHaveLength(1);
    // venda direta na Paytour (canal PAYTOUR) nunca é ligada a nada
    await importar([reserva({ codigoExterno: "PAYTOUR-7005", data: "2030-03-03", contatoNome: "Wilson Carla" })]);
    expect(await q("select 1 from reservas where codigo_externo = 'PAYTOUR-7005'")).toHaveLength(1);
  });

  it("código da Viator citado na observação da cópia liga mesmo com o nome diferente", async () => {
    await importar([doEmail({ codigoExterno: "VIA-555000444", data: "2030-03-05" })]);
    const r = await importar([copia({ codigoExterno: "PAYTOUR-7006", data: "2030-03-05", contatoNome: "Nome Digitado Diferente", referencias: ["VIA-555000444"] })]);
    expect(r.resumo.IGNORAR).toBe(1);
    expect(await q("select 1 from reservas where codigo_externo = 'PAYTOUR-7006'")).toHaveLength(0);
  });
});

describe("revisão de hora em hora na Paytour", () => {
  it("relê sem filtro de alteração, só passeios de ontem em diante, e não mexe no cursor", async () => {
    const { sincronizarPaytour } = await import("../src/servicos/paytour.js");
    const { lerConfig } = await import("../src/config.js");
    const config = lerConfig({ AMBIENTE: "testes", DATABASE_URL, CHAVE_CRIPTOGRAFIA: CHAVE });
    const pedidos: Array<Record<string, unknown>> = [];
    const item = (data: string) => ({ id: "1", produto_tipo: "passeio", quantidade: "1", nome_produto: "City Tour Floripa - Toda Ilha", produto_disponibilidade_data: data, produto_faixa_etaria_nome: "Adulto", nome_utilizador: "Pessoa Fictícia" });
    pedidos.push({ id: "8101", status: "aprovado", cliente_nome: "Futuro Fictício", itens: [item("2030-05-01")] });
    pedidos.push({ id: "8102", status: "aprovado", cliente_nome: "Passado Fictício", itens: [item("2020-05-01")] });
    const consultas: Record<string, string | number>[] = [];
    const cliente = { get: async (caminho: string, p: Record<string, string | number>) => {
      if (caminho === "/pedidos") { consultas.push(p); return { info: { total_paginas: 1 }, itens: pedidos }; }
      return { info: { total_paginas: 1 }, itens: [] };
    } } as never;
    const antes = await q("select cursor from integracoes_estado where chave = 'paytour'");
    const r = await sincronizarPaytour(db, cofre, config, cliente, { revisao: true, agora: new Date("2030-04-01T12:00:00Z") });
    expect(consultas[0]).not.toHaveProperty("updatedAtMin");
    expect(consultas[0]).toHaveProperty("createdAtMin");
    expect(r.resumo.CRIAR).toBe(1);
    expect(await q("select 1 from reservas where codigo_externo = 'PAYTOUR-8102'")).toHaveLength(0);
    expect(await q("select cursor from integracoes_estado where chave = 'paytour'")).toEqual(antes);
  });
});
