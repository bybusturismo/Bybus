import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticator } from "otplib";
import type { FastifyInstance } from "fastify";
import { Cliente, prepararBanco, subirApp } from "./ajuda.js";

let app: FastifyInstance;
let fechar: () => Promise<void>;

beforeAll(async () => {
  await prepararBanco();
  ({ app, fechar } = await subirApp());
});
afterAll(async () => fechar());

async function logado(email: string) {
  const c = new Cliente(app);
  const r = await c.login(email);
  expect(r.statusCode).toBe(200);
  return c;
}

async function primeiraSaida(c: Cliente) {
  const r = await c.req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01");
  expect(r.statusCode).toBe(200);
  return r.json() as Array<{ id: string; data: string; passageiros: number; pagantes: number }>;
}

describe("autenticação", () => {
  it("recusa senha errada sem revelar se o e-mail existe", async () => {
    const c = new Cliente(app);
    const a = await c.login("atendente@bybus.test", "errada-123456");
    const b = await c.login("naoexiste@bybus.test", "errada-123456");
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().mensagem).toBe(b.json().mensagem);
  });

  it("errar algumas vezes não trava; só 10 erros seguidos pausam o acesso", async () => {
    const admin = new Cliente(app);
    await admin.login("admin@bybus.test");
    const { senhaTemporaria } = (await admin.req("POST", "/api/usuarios", { nome: "Usuário Bloqueio", email: "bloqueio@bybus.test", perfil: "GUIA" })).json();
    const c = new Cliente(app);
    for (let i = 0; i < 4; i++) await c.login("bloqueio@bybus.test", "errada-123456");
    expect((await c.login("bloqueio@bybus.test", senhaTemporaria)).statusCode).toBe(200); // acertou: zera a contagem
    for (let i = 0; i < 10; i++) await c.login("bloqueio@bybus.test", "errada-123456");
    // Bloqueada: mesmo com a senha certa, a resposta é a genérica (não revela o bloqueio a terceiros).
    const r = await c.login("bloqueio@bybus.test", senhaTemporaria);
    expect(r.statusCode).toBe(401);
    expect(r.json().codigo).toBe("CREDENCIAIS_INVALIDAS");
  });

  it("exige o cabeçalho anti-CSRF em requisições que alteram dados", async () => {
    const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "a@b.c", senha: "x" } });
    expect(r.statusCode).toBe(403);
  });

  it("sem login não acessa nada", async () => {
    const r = await new Cliente(app).req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01");
    expect(r.statusCode).toBe(401);
  });

  it("logout encerra a sessão", async () => {
    const c = await logado("guia@bybus.test");
    await c.req("POST", "/api/auth/logout");
    const r = await c.req("GET", "/api/auth/eu");
    expect(r.statusCode).toBe(401);
  });
});

describe("MFA obrigatório para administrativos", () => {
  it("supervisor precisa configurar MFA e depois faz login com código", async () => {
    const { app: appMfa, fechar: fecharMfa } = await subirApp({ EXIGIR_MFA_ADMIN: "true" });
    try {
      // Usuário próprio para não afetar os demais testes.
      const admin = new Cliente(app);
      await admin.login("admin@bybus.test");
      const { senhaTemporaria } = (await admin.req("POST", "/api/usuarios", { nome: "Supervisor MFA", email: "sup-mfa@bybus.test", perfil: "SUPERVISOR" })).json();
      const c = new Cliente(appMfa);
      expect((await c.login("sup-mfa@bybus.test", senhaTemporaria)).statusCode).toBe(200);
      expect((await c.req("POST", "/api/auth/senha", { senhaAtual: senhaTemporaria, novaSenha: "SupervisorMfa123" })).statusCode).toBe(200);
      expect((await c.req("GET", "/api/auth/eu")).json().pendencia).toBe("CONFIGURAR_MFA");
      expect((await c.req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01")).statusCode).toBe(403);

      const { segredo } = (await c.req("POST", "/api/auth/mfa/iniciar")).json();
      expect((await c.req("POST", "/api/auth/mfa/ativar", { codigo: "000000" })).statusCode).toBe(400);
      expect((await c.req("POST", "/api/auth/mfa/ativar", { codigo: authenticator.generate(segredo) })).statusCode).toBe(200);
      expect((await c.req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01")).statusCode).toBe(200);

      const novo = new Cliente(appMfa);
      const semCodigo = await novo.login("sup-mfa@bybus.test", "SupervisorMfa123");
      expect(semCodigo.statusCode).toBe(401);
      expect(semCodigo.json().codigo).toBe("MFA_NECESSARIO");
      // O código usado na ativação não pode ser reutilizado no login (proteção contra replay).
      const reuso = await novo.login("sup-mfa@bybus.test", "SupervisorMfa123", authenticator.generate(segredo));
      expect(reuso.statusCode).toBe(401);
      expect(reuso.json().codigo).toBe("MFA_INVALIDO");
    } finally {
      await fecharMfa();
    }
  });
});

describe("usuários", () => {
  it("admin cria usuário com senha temporária e troca obrigatória", async () => {
    const admin = await logado("admin@bybus.test");
    const r = await admin.req("POST", "/api/usuarios", { nome: "Nova Atendente", email: "nova@bybus.test", perfil: "ATENDENTE" });
    expect(r.statusCode).toBe(200);
    const { senhaTemporaria } = r.json();

    const nova = new Cliente(app);
    expect((await nova.login("nova@bybus.test", senhaTemporaria)).statusCode).toBe(200);
    expect((await nova.req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01")).json().codigo).toBe("TROCAR_SENHA");
    expect((await nova.req("POST", "/api/auth/senha", { senhaAtual: senhaTemporaria, novaSenha: "curta" })).statusCode).toBe(400);
    expect((await nova.req("POST", "/api/auth/senha", { senhaAtual: senhaTemporaria, novaSenha: "SenhaNova12345" })).statusCode).toBe(200);
    expect((await nova.req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01")).statusCode).toBe(200);
  });

  it("atendente não gerencia usuários", async () => {
    const c = await logado("atendente@bybus.test");
    expect((await c.req("GET", "/api/usuarios")).statusCode).toBe(403);
  });
});

describe("lista de passageiros", () => {
  it("monta em ordem de embarque com documentos mascarados", async () => {
    const c = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(c);
    const r = await c.req("GET", `/api/saidas/${saida!.id}/manifesto`);
    expect(r.statusCode).toBe(200);
    const { manifesto } = r.json();
    const horarios = manifesto.blocos.filter((b: { ponto: unknown }) => b.ponto).map((b: { ponto: { horario: string; ordem: number } }) => b.ponto.horario + String(b.ponto.ordem).padStart(4, "0"));
    expect(horarios).toEqual([...horarios].sort());
    const docs = manifesto.blocos.flatMap((b: { linhas: Array<{ passageiro: { documento: string | null } }> }) => b.linhas.map((l) => l.passageiro.documento)).filter(Boolean);
    expect(docs.length).toBeGreaterThan(0);
    docs.forEach((d: string) => expect(d).toMatch(/^•••/));
  });

  it("atendente não vê documento completo; supervisor vê e fica auditado", async () => {
    const at = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(at);
    expect((await at.req("GET", `/api/saidas/${saida!.id}/manifesto?documentos=completos`)).statusCode).toBe(403);

    const sup = await logado("supervisor@bybus.test");
    const r = await sup.req("GET", `/api/saidas/${saida!.id}/manifesto?documentos=completos`);
    expect(r.statusCode).toBe(200);
    const docs = r.json().manifesto.blocos.flatMap((b: { linhas: Array<{ passageiro: { documento: string | null; documentoTipo: string } }> }) => b.linhas.map((l) => l.passageiro)).filter((p: { documentoTipo: string }) => p.documentoTipo === "CPF");
    expect(docs[0].documento).toMatch(/^\d{3}\.\d{3}\.\d{3}-\d{2}$/);

    const aud = (await sup.req("GET", "/api/auditoria")).json();
    expect(aud.some((a: { acao: string }) => a.acao === "MANIFESTO_DOCUMENTOS_COMPLETOS")).toBe(true);
  });

  it("motorista vê a lista sem telefones", async () => {
    const m = await logado("motorista@bybus.test");
    const [saida] = await primeiraSaida(m);
    const linhas = (await m.req("GET", `/api/saidas/${saida!.id}/manifesto`)).json().manifesto.blocos.flatMap((b: { linhas: unknown[] }) => b.linhas);
    linhas.forEach((l: { contatoTelefone: string | null }) => expect(l.contatoTelefone).toBeNull());
  });

  it("exporta CSV com proteção contra fórmula", async () => {
    const c = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(c);
    const r = await c.req("GET", `/api/saidas/${saida!.id}/manifesto.csv`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.body.split("\r\n")[0]).toContain("Ponto de embarque");
  });
});

describe("reservas e embarque", () => {
  it("atendente cria reserva com CPF inválido e o sistema alerta", async () => {
    const c = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(c);
    const r = await c.req("POST", `/api/saidas/${saida!.id}/reservas`, {
      canal: "BALCAO", contatoNome: "Cliente Balcão Fictício",
      passageiros: [{ nome: "Cliente Balcão Fictício", categoria: "ADULTO", documentoTipo: "CPF", documento: "111.222.333-44" }],
    });
    expect(r.statusCode).toBe(200);
    const m = (await c.req("GET", `/api/saidas/${saida!.id}/manifesto`)).json().manifesto;
    expect(m.alertas.map((a: { codigo: string }) => a.codigo)).toContain("DOCUMENTO_INVALIDO");
  });

  it("guia registra embarque; motorista não pode", async () => {
    const guia = await logado("guia@bybus.test");
    const [saida] = await primeiraSaida(guia);
    const m = (await guia.req("GET", `/api/saidas/${saida!.id}/manifesto`)).json().manifesto;
    const pid = m.blocos[0].linhas[0].passageiro.id;
    const r = await guia.req("POST", `/api/passageiros/${pid}/embarque`, { status: "EMBARCOU" });
    expect(r.statusCode).toBe(200);
    expect(r.json().embarque).toBe("EMBARCOU");
  });

  it("só supervisor confirma ou cancela a saída", async () => {
    const at = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(at);
    expect((await at.req("PATCH", `/api/saidas/${saida!.id}`, { status: "CONFIRMADA" })).statusCode).toBe(403);
    expect((await at.req("PATCH", `/api/saidas/${saida!.id}`, { status: "PREVISTA" })).statusCode).toBe(403);
    const sup = await logado("supervisor@bybus.test");
    expect((await sup.req("PATCH", `/api/saidas/${saida!.id}`, { status: "CONFIRMADA" })).statusCode).toBe(200);
  });

  it("não permite inverter a ordem do transfer", async () => {
    const sup = await logado("supervisor@bybus.test");
    const [passeio] = (await sup.req("GET", "/api/passeios")).json();
    const pontos = (await sup.req("GET", `/api/passeios/${passeio.id}/pontos`)).json();
    const jurere = pontos.find((p: { nome: string }) => p.nome.includes("Jurerê"));
    const r = await sup.req("PATCH", `/api/pontos/${jurere.id}`, { horario: "06:30" });
    expect(r.statusCode).toBe(400);
    expect(r.json().codigo).toBe("ORDEM_TRANSFER");
  });
});

describe("importação", () => {
  const email = (ref: string, pax = "2 Adult") => `| Booking ref. | ${ref} |
| Product booking ref. | BYB-T${ref.replace(/\D/g, "")} |
| Ext. booking ref | 77${ref.replace(/\D/g, "")} |
| Product | 165696P2 - Floripa City Tour by Bus - Whole Island |
| Sold by | Viator.com |
| Booking channel | Viator.com |
| Customer | Teste, Pessoa |
| Customer phone | +1 555-000-0001 |
| Date | Sat 24.Oct '26 @ 08:00 |
| PAX | ${pax} |`;

  it("prévia não grava; confirmação grava; reimportar não duplica; cancelamento cancela", async () => {
    const c = await logado("atendente@bybus.test");
    const previa = await c.req("POST", "/api/importacoes/bokun-email", { emails: [{ assunto: "New booking", corpo: email("VIA-555000111") }] });
    expect(previa.json().resumo.CRIAR).toBe(1);
    const previa2 = await c.req("POST", "/api/importacoes/bokun-email", { emails: [{ assunto: "New booking", corpo: email("VIA-555000111") }] });
    expect(previa2.json().resumo.CRIAR).toBe(1);

    expect((await c.req("POST", "/api/importacoes/bokun-email", { emails: [{ assunto: "New booking", corpo: email("VIA-555000111") }], confirmar: true })).json().resumo.CRIAR).toBe(1);
    expect((await c.req("POST", "/api/importacoes/bokun-email", { emails: [{ assunto: "New booking", corpo: email("VIA-555000111") }], confirmar: true })).json().resumo.ATUALIZAR).toBe(1);
    expect((await c.req("POST", "/api/importacoes/bokun-email", { emails: [{ assunto: "Cancelled booking", corpo: email("VIA-555000111") }], confirmar: true })).json().resumo.CANCELAR).toBe(1);
  });

  it("importa CSV da Paytour; o espelho de OTA com o código da Viator é ligado à reserva do e-mail (não duplica)", async () => {
    const c = await logado("atendente@bybus.test");
    await c.req("POST", "/api/importacoes/bokun-email", { emails: [{ assunto: "New booking", corpo: email("VIA-555000222", "1 Senior") }], confirmar: true });
    const csv = [
      "Código;Data;Atividade;Nome;Documento;Categoria;Ponto de embarque;Afiliado;Status;Observações",
      "9001;24/10/2026;City Tour Toda Ilha;Família Csv Teste;529.982.247-25;Adulto;Villa Romana Shopping;;Confirmada;",
      "9001;24/10/2026;City Tour Toda Ilha;Filho Csv Teste;;Infantil;Villa Romana Shopping;;Confirmada;",
      "9002;24/10/2026;City Tour Toda Ilha;Pessoa Teste;1111;Sênior;;tripadvisorinternobybus@gmail.com;Confirmada;VIA-555000222",
      "9003;24/10/2026;Passeio de Escuna;Outro Passeio;;Adulto;;;Confirmada;",
    ].join("\n");
    const r = await c.req("POST", "/api/importacoes/paytour-csv", { conteudo: csv, confirmar: true });
    expect(r.statusCode).toBe(200);
    // 19/12/2026: a cópia da Viator lançada na Paytour (9002, cita VIA-555000222) é ligada à reserva do e-mail.
    expect(r.json().resumo).toMatchObject({ CRIAR: 1, IGNORAR: 2 });

    const saidas = await primeiraSaida(c);
    const s24 = saidas.find((s) => s.data === "2026-10-24")!;
    const m = (await c.req("GET", `/api/saidas/${s24.id}/manifesto`)).json().manifesto;
    expect(m.alertas.map((a: { codigo: string }) => a.codigo)).not.toContain("POSSIVEL_DUPLICATA");
    const villa = m.blocos.find((b: { ponto: { nome: string } | null }) => b.ponto?.nome === "Villa Romana Shopping");
    const nomes = villa.linhas.map((l: { passageiro: { nome: string } }) => l.passageiro.nome);
    // Fora da produção os nomes são anonimizados (LGPD); a família continua junta no mesmo ponto.
    const importados = nomes.filter((n: string) => n.endsWith("(fictício)"));
    expect(importados).toHaveLength(2);
    expect(nomes.indexOf(importados[1])).toBe(nomes.indexOf(importados[0]) + 1);
    expect(JSON.stringify(m)).not.toMatch(/Csv Teste|529\.?982/);
  });
});

describe("endurecimento (revisão de segurança)", () => {
  it("auditoria não pode ser alterada nem apagada", async () => {
    const pg = await import("pg");
    const c = new pg.default.Client({ connectionString: (await import("./ajuda.js")).DATABASE_URL });
    await c.connect();
    try {
      await expect(c.query("UPDATE auditoria SET acao = 'X'")).rejects.toThrow(/imutável/);
      await expect(c.query("DELETE FROM auditoria")).rejects.toThrow(/imutável/);
    } finally {
      await c.end();
    }
  });

  it("produção aceita a verificação em duas etapas desligada (decisão do dono, 09/11/2026) e exige AMBIENTE", async () => {
    const { lerConfig } = await import("../src/config.js");
    const base = { DATABASE_URL: "postgres://x@y/z", CHAVE_CRIPTOGRAFIA: Buffer.alloc(32).toString("base64") };
    expect(lerConfig({ ...base, AMBIENTE: "producao" }).EXIGIR_MFA_ADMIN).toBe(false);
    expect(() => lerConfig(base)).toThrow(/AMBIENTE/);
    // Dados reais só com autorização e só em desenvolvimento (LGPD, ADR 0006).
    expect(() => lerConfig({ ...base, AMBIENTE: "testes", DADOS_REAIS_AUTORIZADOS: "true" })).toThrow(/DADOS_REAIS_AUTORIZADOS/);
    const { deveAnonimizar } = await import("../src/config.js");
    expect(deveAnonimizar(lerConfig({ ...base, AMBIENTE: "testes" }))).toBe(true);
    expect(deveAnonimizar(lerConfig({ ...base, AMBIENTE: "desenvolvimento", DADOS_REAIS_AUTORIZADOS: "true" }))).toBe(false);
    expect(deveAnonimizar(lerConfig({ ...base, AMBIENTE: "producao" }))).toBe(false);
  });

  it("aceita o .env de produção do exemplo com as variáveis opcionais vazias", async () => {
    const { lerConfig } = await import("../src/config.js");
    const { readFileSync } = await import("node:fs");
    const texto = readFileSync(new URL("../../../implantacao/producao.env.exemplo", import.meta.url), "utf8");
    const env = Object.fromEntries(texto.split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    const c = lerConfig({ ...env, DATABASE_URL: "postgres://x@y/z", CHAVE_CRIPTOGRAFIA: Buffer.alloc(32).toString("base64"), POSTGRES_PASSWORD: "x" });
    expect(c.AMBIENTE).toBe("producao");
    expect(c.PAYTOUR_APP_KEY).toBeUndefined();
  });

  it("lista e encerra sessões do próprio usuário", async () => {
    const a = await logado("guia@bybus.test");
    const b = await logado("guia@bybus.test");
    const lista = (await a.req("GET", "/api/auth/sessoes")).json();
    const outra = lista.find((s: { atual: boolean }) => !s.atual);
    expect(outra).toBeTruthy();
    expect((await a.req("DELETE", `/api/auth/sessoes/${outra.id}`)).statusCode).toBe(200);
    const r = await b.req("GET", "/api/auth/eu");
    expect([200, 401]).toContain(r.statusCode);
  });

  it("e-mail da Bókun malicioso não derruba a API", async () => {
    const c = await logado("atendente@bybus.test");
    const inicio = Date.now();
    const r = await c.req("POST", "/api/importacoes/bokun-email", { emails: [{ assunto: "x", corpo: "|a|" + " ".repeat(90_000) + "x" }] });
    expect(r.statusCode).toBe(400);
    expect(Date.now() - inicio).toBeLessThan(2000);
  });
});

describe("correções apontadas pelo front-end", () => {
  it("editar reserva sem mandar e-mail não apaga o e-mail", async () => {
    const c = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(c);
    const r = (await c.req("POST", `/api/saidas/${saida!.id}/reservas`, {
      canal: "BALCAO", contatoNome: "Titular Email Teste", contatoEmail: "titular@exemplo.invalid",
      passageiros: [{ nome: "Titular Email Teste", categoria: "ADULTO" }],
    })).json();
    const editada = (await c.req("PATCH", `/api/reservas/${r.id}`, { observacoes: "só obs" })).json();
    expect(editada.contatoEmail).toBe("titular@exemplo.invalid");
  });

  it("trocar tipo de documento sem número é recusado", async () => {
    const c = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(c);
    const m = (await c.req("GET", `/api/saidas/${saida!.id}/manifesto`)).json().manifesto;
    const pid = m.blocos[0].linhas[0].passageiro.id;
    const r = await c.req("PATCH", `/api/passageiros/${pid}`, { documentoTipo: "RG" });
    expect(r.statusCode).toBe(400);
  });

  it("GET /api/saidas/:id devolve a saída sem gravar auditoria de manifesto", async () => {
    const c = await logado("atendente@bybus.test");
    const [saida] = await primeiraSaida(c);
    const r = await c.req("GET", `/api/saidas/${saida!.id}`);
    expect(r.statusCode).toBe(200);
    expect(r.json().passeio.codigo).toBe("TODA_ILHA");
  });
});

describe("Fase 1: praças, perfis configuráveis e pessoas", () => {
  async function admin() { return logado("admin@bybus.test"); }

  it("separa os dados por praça: supervisor de BC não vê saídas de Florianópolis", async () => {
    const a = await admin();
    const unidades = (await a.req("GET", "/api/unidades")).json();
    const bc = unidades.find((u: { codigo: string }) => u.codigo === "BC");
    const passeio = (await a.req("POST", "/api/passeios", { codigo: "OCEANIC_TESTE", nome: "Transporte Oceanic (teste)", cidade: "Balneário Camboriú", unidadeId: bc.id, linha: "FRETAMENTO", capacidadePadrao: 50 })).json();
    expect(passeio.linha).toBe("FRETAMENTO");
    const saidaBc = (await a.req("POST", "/api/saidas", { passeioId: passeio.id, data: "2026-12-01" })).json();

    const supBc = await logado("supervisor.bc@bybus.test");
    const lista = (await supBc.req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01")).json();
    expect(lista.map((s: { id: string }) => s.id)).toEqual([saidaBc.id]);
    const supFln = await logado("supervisor@bybus.test");
    const [saidaFln] = (await supFln.req("GET", "/api/saidas?de=2000-01-01&ate=2100-01-01")).json();
    expect((await supBc.req("GET", `/api/saidas/${saidaFln.id}/manifesto`)).statusCode).toBe(404);
    expect((await supBc.req("PATCH", `/api/saidas/${saidaFln.id}`, { status: "CANCELADA" })).statusCode).toBe(404);
    expect((await supFln.req("GET", `/api/saidas/${saidaBc.id}`)).statusCode).toBe(404);
  });

  it("admin cria perfil personalizado e ele vale na hora", async () => {
    const a = await admin();
    const perfil = (await a.req("POST", "/api/perfis", { codigo: "LIDER_TESTE", nome: "Líder (teste)", permissoes: ["manifesto:ver", "embarque:registrar"] })).json();
    expect(perfil.codigo).toBe("LIDER_TESTE");
    const unidades = (await a.req("GET", "/api/unidades")).json();
    const fln = unidades.find((u: { codigo: string }) => u.codigo === "FLN");
    const { senhaTemporaria } = (await a.req("POST", "/api/usuarios", { nome: "Líder Teste", email: "lider@bybus.test", perfil: "LIDER_TESTE", unidadeIds: [fln.id] })).json();
    const l = new Cliente(app);
    await l.login("lider@bybus.test", senhaTemporaria);
    await l.req("POST", "/api/auth/senha", { senhaAtual: senhaTemporaria, novaSenha: "LiderTeste12345" });
    const eu = (await l.req("GET", "/api/auth/eu")).json();
    expect(eu.permissoes).toEqual(["manifesto:ver", "embarque:registrar"]);
    expect(eu.unidades.map((u: { codigo: string }) => u.codigo)).toEqual(["FLN"]);
    const [saida] = await primeiraSaida(l);
    expect((await l.req("POST", `/api/saidas/${saida!.id}/reservas`, { canal: "BALCAO", contatoNome: "X Teste", passageiros: [{ nome: "X", categoria: "ADULTO" }] })).statusCode).toBe(403);

    // Tirar a permissão encerra a sessão de quem usa o perfil.
    await a.req("PATCH", `/api/perfis/${perfil.id}`, { permissoes: ["manifesto:ver"] });
    expect((await l.req("GET", "/api/auth/eu")).statusCode).toBe(401);
  });

  it("perfil Administrador não pode ter permissões alteradas e permissão desconhecida é recusada", async () => {
    const a = await admin();
    const perfis = (await a.req("GET", "/api/perfis")).json();
    const adm = perfis.find((p: { codigo: string }) => p.codigo === "ADMIN");
    expect((await a.req("PATCH", `/api/perfis/${adm.id}`, { permissoes: [] })).statusCode).toBe(400);
    expect((await a.req("POST", "/api/perfis", { codigo: "X1", nome: "X", permissoes: ["tudo:liberado"] })).statusCode).toBe(400);
  });

  it("cadastro de pessoas: atendente vê guias sem documento; equipe validada por praça", async () => {
    const sup = await logado("supervisor@bybus.test");
    const unidades = (await sup.req("GET", "/api/unidades")).json();
    const fln = unidades[0];
    const guia = (await sup.req("POST", "/api/pessoas", { nome: "Guia Cadastro Teste", papeis: ["GUIA"], unidadeId: fln.id, documentoTipo: "CPF", documento: "529.982.247-25", idiomas: ["Inglês"] })).json();
    expect(guia.documento).toBe("•••4725");
    expect(guia.documentoCifrado).toBeUndefined();

    const at = await logado("atendente@bybus.test");
    const guias = (await at.req("GET", "/api/pessoas?papel=GUIA")).json();
    const g = guias.find((p: { id: string }) => p.id === guia.id);
    expect(g).toBeTruthy();
    expect(g.documento).toBeUndefined();
    expect((await at.req("POST", "/api/pessoas", { nome: "Y", papeis: ["GUIA"], unidadeId: fln.id })).statusCode).toBe(403);

    const [saida] = await primeiraSaida(sup);
    const r = await sup.req("PATCH", `/api/saidas/${saida!.id}`, { guiaId: guia.id });
    expect(r.statusCode).toBe(200);
    expect(r.json().guia).toBe("Guia Cadastro Teste");

    const a = await admin();
    const motoristasBc = (await a.req("GET", "/api/pessoas?papel=MOTORISTA")).json().filter((p: { unidadeId: string }) => p.unidadeId !== fln.id);
    expect((await sup.req("PATCH", `/api/saidas/${saida!.id}`, { motoristaId: motoristasBc[0].id })).statusCode).toBe(400);
  });

  it("ponto de embarque de outro passeio é recusado", async () => {
    const a = await admin();
    const passeios = (await a.req("GET", "/api/passeios")).json();
    const oceanic = passeios.find((p: { codigo: string }) => p.codigo === "OCEANIC_TESTE");
    const toda = passeios.find((p: { codigo: string }) => p.codigo === "TODA_ILHA");
    const pontos = (await a.req("GET", `/api/passeios/${toda.id}/pontos`)).json();
    const saidaOceanic = (await a.req("GET", `/api/saidas?de=2026-12-01&ate=2026-12-01&passeioId=${oceanic.id}`)).json()[0];
    const r = await a.req("POST", `/api/saidas/${saidaOceanic.id}/reservas`, { canal: "BALCAO", contatoNome: "Z Teste", pontoEmbarqueId: pontos[0].id, passageiros: [{ nome: "Z", categoria: "ADULTO" }] });
    expect(r.statusCode).toBe(400);
    expect(r.json().codigo).toBe("PONTO_INVALIDO");
  });
});

describe("anti-escalonamento (revisão de segurança da Fase 1)", () => {
  // Gerente de BC com "usuarios:gerenciar" mas sem todas as praças.
  async function gerenteBc() {
    const a = await logado("admin@bybus.test");
    const unidades = (await a.req("GET", "/api/unidades")).json();
    const bc = unidades.find((u: { codigo: string }) => u.codigo === "BC");
    const fln = unidades.find((u: { codigo: string }) => u.codigo === "FLN");
    await a.req("POST", "/api/perfis", { codigo: "GERENTE_TESTE", nome: "Gerente (teste)", permissoes: ["usuarios:gerenciar", "manifesto:ver", "embarque:registrar"] });
    const { senhaTemporaria, usuario } = (await a.req("POST", "/api/usuarios", { nome: "Gerente BC", email: "gerente.bc@bybus.test", perfil: "GERENTE_TESTE", unidadeIds: [bc.id] })).json();
    const g = new Cliente(app);
    await g.login("gerente.bc@bybus.test", senhaTemporaria);
    await g.req("POST", "/api/auth/senha", { senhaAtual: senhaTemporaria, novaSenha: "GerenteBc123456" });
    const usuarios = (await a.req("GET", "/api/usuarios")).json();
    const adminId = usuarios.find((u: { email: string }) => u.email === "admin@bybus.test").id;
    return { g, a, bc, fln, meuId: usuario.id, adminId };
  }

  it("não consegue se promover nem criar administrador", async () => {
    const { g, meuId, fln } = await gerenteBc();
    expect((await g.req("PATCH", `/api/usuarios/${meuId}`, { todasUnidades: true })).statusCode).toBe(400);
    expect((await g.req("PATCH", `/api/usuarios/${meuId}`, { perfil: "ADMIN" })).statusCode).toBe(400);
    expect((await g.req("POST", "/api/usuarios", { nome: "Xx Teste", email: "x1@bybus.test", perfil: "ADMIN", todasUnidades: true })).statusCode).toBe(403);
    expect((await g.req("POST", "/api/usuarios", { nome: "Xx Teste", email: "x2@bybus.test", perfil: "SUPERVISOR" })).statusCode).toBe(403);
    expect((await g.req("POST", "/api/usuarios", { nome: "Xx Teste", email: "x3@bybus.test", perfil: "GUIA", unidadeIds: [fln.id] })).statusCode).toBe(403);
  });

  it("não alcança o administrador nem usuários de outra praça", async () => {
    const { g, adminId } = await gerenteBc().catch(async () => {
      // perfil/usuário já criados no teste anterior
      const g = new Cliente(app); await g.login("gerente.bc@bybus.test", "GerenteBc123456");
      const a = await logado("admin@bybus.test");
      const adminId = (await a.req("GET", "/api/usuarios")).json().find((u: { email: string }) => u.email === "admin@bybus.test").id;
      return { g, adminId };
    });
    const r = await g.req("PATCH", `/api/usuarios/${adminId}`, { redefinirSenha: true, redefinirMfa: true });
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain("senhaTemporaria\":\"");
    const lista = (await g.req("GET", "/api/usuarios")).json().map((u: { email: string }) => u.email);
    expect(lista).not.toContain("admin@bybus.test");
    expect(lista).not.toContain("supervisor@bybus.test");
  });

  it("não cria perfil com permissões que não tem nem edita perfis do sistema", async () => {
    const g = new Cliente(app);
    await g.login("gerente.bc@bybus.test", "GerenteBc123456");
    expect((await g.req("POST", "/api/perfis", { codigo: "SUPER_X", nome: "Super X", permissoes: ["manifesto:documentos"] })).statusCode).toBe(403);
    const a = await logado("admin@bybus.test");
    const sup = (await a.req("GET", "/api/perfis")).json().find((p: { codigo: string }) => p.codigo === "SUPERVISOR");
    expect((await g.req("PATCH", `/api/perfis/${sup.id}`, { permissoes: ["manifesto:ver"] })).statusCode).toBe(403);
  });

  it("não deixa a empresa sem administrador ativo", async () => {
    const a = await logado("admin@bybus.test");
    const eu = (await a.req("GET", "/api/auth/eu")).json();
    expect((await a.req("PATCH", `/api/usuarios/${eu.usuario.id}`, { ativo: false })).statusCode).toBe(400);
  });
});

describe("ajustes pedidos pelo front (Fase 1)", () => {
  it("filtro de pessoas por praça inclui quem atende todas as praças", async () => {
    const a = await logado("admin@bybus.test");
    const fln = (await a.req("GET", "/api/unidades")).json().find((u: { codigo: string }) => u.codigo === "FLN");
    const todas = (await a.req("POST", "/api/pessoas", { nome: "Guia Todas Praças", papeis: ["GUIA"], unidadeId: null })).json();
    const lista = (await a.req("GET", `/api/pessoas?papel=GUIA&unidadeId=${fln.id}`)).json();
    expect(lista.some((p: { id: string }) => p.id === todas.id)).toBe(true);
  });

  it("gestor de produtos lista passeios inativos; /eu informa administrador", async () => {
    const a = await logado("admin@bybus.test");
    const [p] = (await a.req("GET", "/api/passeios")).json();
    await a.req("PATCH", `/api/passeios/${p.id}`, { ativo: false });
    expect((await a.req("GET", "/api/passeios")).json().some((x: { id: string }) => x.id === p.id)).toBe(false);
    expect((await a.req("GET", "/api/passeios?incluirInativos=true")).json().some((x: { id: string }) => x.id === p.id)).toBe(true);
    await a.req("PATCH", `/api/passeios/${p.id}`, { ativo: true });
    expect((await a.req("GET", "/api/auth/eu")).json().administrador).toBe(true);
    const perfis = (await a.req("GET", "/api/perfis")).json();
    expect(perfis.find((x: { codigo: string }) => x.codigo === "ADMIN").permissoes).toContain("produtos:gerenciar");
  });
});

describe("entrada automática de e-mails de reserva (robô do Gmail)", () => {
  const TOKEN = "token-de-teste-com-mais-de-32-caracteres-ok";
  // E-mail no formato real da Bókun, com dados FICTÍCIOS.
  const corpoBokun = `| Booking ref. | VIA-555000999 |
| Product booking ref. | BYB-T555000999 |
| Product | 165696P2 - Floripa City Tour by Bus - Whole Island |
| Sold by | Viator.com |
| Customer | Ficticio, Cliente |
| Customer phone | +1 555-000-0002 |
| Date | Sun 25.Oct '26 @ 08:00 |
| PAX | 2 Adult |`;
  const enviar = (a: FastifyInstance, token: string | null, mensagens: unknown[]) =>
    a.inject({ method: "POST", url: "/api/integracoes/emails", payload: { mensagens } as never, headers: { "x-bybus": "1", ...(token ? { authorization: `Bearer ${token}` } : {}) } });

  it("fica desligada sem token configurado e recusa token errado", async () => {
    expect((await enviar(app, TOKEN, [{ id: "m1", remetente: "no-reply@bokun.io", assunto: "New booking", corpo: corpoBokun }])).statusCode).toBe(404);
    const comToken = await subirApp({ INTEGRACAO_EMAIL_TOKEN: TOKEN });
    try {
      expect((await enviar(comToken.app, null, [{ id: "m1", remetente: "x", corpo: "y" }])).statusCode).toBe(401);
      expect((await enviar(comToken.app, TOKEN + "x", [{ id: "m1", remetente: "x", corpo: "y" }])).statusCode).toBe(401);
    } finally {
      await comToken.fechar();
    }
  });

  it("importa Bókun/Viator e Decolar anonimizados e não duplica", async () => {
    const comToken = await subirApp({ INTEGRACAO_EMAIL_TOKEN: TOKEN });
    try {
      const msgs = [
        { id: "m1", remetente: "Bókun <no-reply@bokun.io>", assunto: "New booking: Sun 25.Oct '26 @ 08:00", corpo: corpoBokun },
        // Formato real da Decolar (PAM), com dados FICTÍCIOS.
        { id: "m2", remetente: "Decolar <reservas@decolar.com>", assunto: "Nova reserva", corpo: "Informamos que foi gerada uma nova reserva.\nTitular da reserva: Pessoa Ficticia Decolar (Contatar passageiro *)\nPassageiros: Adultos: 2 | Crianças: 0 | Infantes: 0\nCódigo de reserva PAM: 8700001\nID Compra Decolar: 13600000001\nProduto comprado: Descubra Floripa a bordo do Floripa by Bus Tour: Toda ilha\nData de excursão: 25/10/2026" },
        { id: "m3", remetente: "promo@loja.com", assunto: "Oferta", corpo: "texto" },
        { id: "m4", remetente: "Decolar <as-viagens@decolar.com>", assunto: "✍️ Precisamos da sua ajuda com a reserva 7000000", corpo: "Precisamos solicitar a alteração das datas da reserva sem cobranças." },
      ];
      const r = await enviar(comToken.app, TOKEN, msgs);
      expect(r.statusCode).toBe(200);
      expect(r.json().resumo).toMatchObject({ mensagens: 4, CRIAR: 2, semLeitor: 0, precisamAtencao: 1, naoReconhecidas: 1 });
      expect(r.json().mensagens.map((m: { resultado: string; canal: string | null }) => `${m.resultado}:${m.canal}`)).toEqual(["IMPORTADO:BOKUN", "IMPORTADO:DECOLAR", "NAO_RECONHECIDO:null", "ATENCAO:DECOLAR"]);
      expect(JSON.stringify(r.json())).not.toMatch(/Ficticio, Cliente|Ficticia Decolar/);
      // Reenviar o mesmo e-mail não cria outra reserva.
      expect((await enviar(comToken.app, TOKEN, msgs.slice(0, 1))).json().resumo).toMatchObject({ ATUALIZAR: 1 });
      const adm = new Cliente(comToken.app);
      await adm.login("admin@bybus.test");
      const situacao = (await adm.req("GET", "/api/integracoes/emails")).json();
      expect(situacao).toMatchObject({ configurada: true, ultimoResultado: { mensagens: 1, ATUALIZAR: 1 } });
      expect(JSON.stringify(situacao)).not.toContain(TOKEN);

      const c = await logado("admin@bybus.test");
      const s25 = (await primeiraSaida(c)).find((s) => s.data === "2026-10-25")!;
      const m = (await c.req("GET", `/api/saidas/${s25.id}/manifesto`)).json().manifesto;
      const texto = JSON.stringify(m);
      expect(texto).not.toContain("Ficticio, Cliente");
      expect(texto).toContain("(fictício)");
      expect(m.alertas.map((a: { codigo: string }) => a.codigo)).toContain("SEM_PONTO_EMBARQUE");
    } finally {
      await comToken.fechar();
    }
  });
});

describe("sincronização com a API da Paytour (servidor simulado)", () => {
  it("faz login com App Key/Secret, importa pedidos anonimizados, não duplica e cancela", async () => {
    const http = await import("node:http");
    let status = "aprovado";
    const recebidos: string[] = [];
    // Pedido no formato da documentação da API v2, com dados FICTÍCIOS.
    const pedido = () => ({
      id: "7001", status, cliente_nome: "Comprador Ficticio", cliente_email: "c@exemplo.com", cliente_celular: "(48) 90000-0001",
      data_hora_atualizacao: "2026-10-20 10:00:00",
      itens: [{
        id: "1", produto_tipo: "passeio", quantidade: "2", nome_produto: "City Tour Floripa - Toda Ilha",
        produto_disponibilidade_data: "2026-10-26", produto_disponibilidade_hora: "08:00", produto_faixa_etaria_nome: "Adulto",
        formulario: [{ chave: "nome", valor: "Passageira Ficticia Paytour", tipo: "nome_completo" }, { chave: "embarque", label: "Ponto de embarque", valor: "Villa Romana Shopping" }],
      }],
    });
    const servidor = http.createServer((req, res) => {
      recebidos.push(`${req.method} ${req.url} ${req.headers.authorization ?? ""}`);
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/v2/lojas/login")) {
        const ok = req.headers.authorization === `Basic ${Buffer.from("chave-app-teste:segredo-app-teste").toString("base64")}`;
        res.statusCode = ok ? 200 : 401;
        return res.end(JSON.stringify(ok ? { access_token: "tok-1", expires_in: Math.floor(Date.now() / 1000) + 3600, token_type: "bearer" } : { message: "Unauthorized.", code: 1 }));
      }
      if (req.url?.startsWith("/v2/afiliados") && req.headers.authorization === "Bearer tok-1") {
        return res.end(JSON.stringify({ info: { total_paginas: 1 }, itens: [{ id: "12823", nome: "TripAdvisor interno", empresa: null }] }));
      }
      if (req.url?.startsWith("/v2/pedidos") && req.headers.authorization === "Bearer tok-1") {
        res.statusCode = 201; // a documentação mostra 201 na listagem
        return res.end(JSON.stringify({ info: { total: 1, pagina: 1, total_paginas: 1, por_pagina: 100 }, itens: [pedido()] }));
      }
      res.statusCode = 401;
      res.end("{}");
    });
    await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
    const porta = (servidor.address() as { port: number }).port;
    const comPaytour = await subirApp({ PAYTOUR_APP_KEY: "chave-app-teste", PAYTOUR_APP_SECRET: "segredo-app-teste", PAYTOUR_URL: `http://127.0.0.1:${porta}/v2`, PAYTOUR_SINCRONIZAR_MINUTOS: "0" });
    try {
      const c = new Cliente(comPaytour.app);
      await c.login("admin@bybus.test");
      expect((await c.req("GET", "/api/integracoes/paytour")).json()).toMatchObject({ configurada: true });

      const r1 = await c.req("POST", "/api/integracoes/paytour/sincronizar", {});
      expect(r1.statusCode).toBe(200);
      expect(r1.json()).toMatchObject({ pedidos: 1, resumo: { CRIAR: 1 } });
      expect(recebidos.some((l) => l.includes("updatedAtMin=") && l.includes("includeItems=1"))).toBe(true);
      expect((await c.req("POST", "/api/integracoes/paytour/sincronizar", {})).json().resumo).toMatchObject({ ATUALIZAR: 1, CRIAR: 0 });

      const s26 = (await primeiraSaida(c)).find((s) => s.data === "2026-10-26")!;
      const m = (await c.req("GET", `/api/saidas/${s26.id}/manifesto`)).json().manifesto;
      const villa = m.blocos.find((b: { ponto: { nome: string } | null }) => b.ponto?.nome === "Villa Romana Shopping");
      expect(villa.linhas.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(m)).not.toMatch(/Ficticia Paytour|Comprador Ficticio/);

      status = "cancelado";
      expect((await c.req("POST", "/api/integracoes/paytour/sincronizar", {})).json().resumo).toMatchObject({ CANCELAR: 1 });
      const estado = (await c.req("GET", "/api/integracoes/paytour")).json();
      expect(estado.ultimoErro).toBeNull();
      expect(JSON.stringify(estado)).not.toContain("segredo-app-teste");
    } finally {
      await comPaytour.fechar();
      servidor.close();
    }
  });

  it("sem credenciais, avisa que não está configurada", async () => {
    const c = await logado("admin@bybus.test");
    expect((await c.req("POST", "/api/integracoes/paytour/sincronizar", {})).json().codigo).toBe("PAYTOUR_NAO_CONFIGURADA");
  });
});

describe("casamento de pontos de embarque (textos reais da Paytour)", () => {
  it("reconhece o ponto citado primeiro e todos os pontos oficiais", async () => {
    const { casarPonto } = await import("../src/servicos/importacao.js");
    const { PONTOS_TODA_ILHA } = await import("@bybus/core");
    const pontos = PONTOS_TODA_ILHA.map((p, i) => ({ ...p, id: String(i) }));
    const casos: Array<[string, string]> = [
      ["8h25 - Em frente ao  hotel Ibis (Av. Rio Branco, 37. Próximo ao hotel Lumar, Ecobox Hostel, Farol da Ilha, Valerim e Faial)", "Hotel Ibis"],
      ["8h - No ponto de táxi do Villa Romana Shopping (Rua Santa Mônica), próximo aos hotéis Interclass Trindade, Mercure Convention e Quinta da Bica D'agua", "Villa Romana Shopping"],
      ["8h45 - Em frente a Catedral Metropolitana Nossa Senhora do Desterro - Praça XV de Novembro", "Catedral Metropolitana — Praça XV de Novembro"],
      ["6h40 - Transfer partindo de Ingleses (Possui custo adicional)", "Transfer — Ingleses"],
      ["7h10 - Transfer partindo de Jurerê (Possui custo adicional)", "Transfer — Jurerê"],
      ["8h15 - Nos fundos do hotel Majestic (Rua Heitor Luz - Praça Lauro Müller)", "Hotel Majestic (fundos)"],
    ];
    for (const [texto, esperado] of casos) expect(casarPonto(texto, pontos)?.nome).toBe(esperado);
  });
});

describe("escala mensal de guias e motoristas", () => {
  it("planeja, publica, exige motivo na troca e leva a equipe para a saída", async () => {
    const c = await logado("admin@bybus.test");
    const toda = (await c.req("GET", "/api/passeios")).json().find((p: { codigo: string }) => p.codigo === "TODA_ILHA");
    const equipe = (await c.req("GET", `/api/escala/equipe?passeioId=${toda.id}`)).json();
    const [g1, g2] = equipe.guias;
    const [m1] = equipe.motoristas;
    expect(g1 && g2 && m1).toBeTruthy();
    expect(equipe.motoristas.every((m: { nome: string }) => !/Edu|Fred|Gil/.test(m.nome))).toBe(true); // só da praça (FLN)

    const salvar = (dias: unknown[], extra: Record<string, unknown> = {}) => c.req("PUT", "/api/escala", { passeioId: toda.id, mes: "2030-03", dias, ...extra });
    expect((await salvar([{ data: "2030-03-05", guiaId: g1.id, motoristaId: null }], { motoristaPadraoId: m1.id })).statusCode).toBe(200);
    expect((await salvar([{ data: "2030-03-05", guiaId: g2.id, motoristaId: null }])).statusCode).toBe(200); // ainda não publicada
    expect((await salvar([], { publicar: true })).statusCode).toBe(200);
    const bloqueada = await salvar([{ data: "2030-03-05", guiaId: g1.id, motoristaId: null }]);
    expect(bloqueada.statusCode).toBe(409);
    expect(bloqueada.json().codigo).toBe("TROCA_EXIGE_MOTIVO");

    // Saída criada depois recebe guia da escala e o motorista padrão.
    const saida = (await c.req("POST", "/api/saidas", { passeioId: toda.id, data: "2030-03-05" })).json();
    expect(saida).toMatchObject({ guiaId: g2.id, motoristaId: m1.id });

    expect((await c.req("POST", "/api/escala/troca", { passeioId: toda.id, data: "2030-03-05", guiaId: g1.id, motivo: "x" })).statusCode).toBe(400);
    expect((await c.req("POST", "/api/escala/troca", { passeioId: toda.id, data: "2030-03-05", guiaId: g1.id, motivo: "Guia com febre" })).statusCode).toBe(200);
    const dia = (await c.req("GET", `/api/escala?passeioId=${toda.id}&mes=2030-03`)).json().dias.find((d: { data: string }) => d.data === "2030-03-05");
    expect(dia).toMatchObject({ guiaId: g1.id, origem: "TROCA", motivo: "Guia com febre", publicada: true });
    expect((await c.req("GET", `/api/saidas/${saida.id}`)).json().saida.guiaId).toBe(g1.id); // a troca vai para a saída
    const aud = (await c.req("GET", "/api/auditoria?acao=ESCALA_TROCA")).json();
    expect(JSON.stringify(aud)).toContain("Guia com febre");
  });

  it("quem não tem a permissão não monta a escala", async () => {
    const c = await logado("atendente@bybus.test");
    const toda = (await c.req("GET", "/api/passeios")).json().find((p: { codigo: string }) => p.codigo === "TODA_ILHA");
    expect((await c.req("PUT", "/api/escala", { passeioId: toda.id, mes: "2030-03", dias: [] })).statusCode).toBe(403);
  });
});

describe("link de embarque do passageiro e conferência", () => {
  it("passageiro escolhe o ponto pelo link; equipe confere; link inválido não revela nada", async () => {
    const c = await logado("admin@bybus.test");
    // Saída futura com reserva confirmada (o link vence no fim do dia do passeio).
    const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
    let saida: { id: string; data: string } | undefined;
    let r: { id: string } | undefined;
    for (const s of (await primeiraSaida(c)).filter((x) => x.data >= hoje)) {
      r = (await c.req("GET", `/api/saidas/${s.id}/reservas`)).json().find((x: { status: string }) => x.status === "CONFIRMADA");
      if (r) { saida = s; break; }
    }
    expect(r).toBeTruthy();
    const link = (await c.req("POST", `/api/reservas/${r!.id}/link-embarque`)).json();
    expect(link.caminho).toMatch(/^\/embarque\/[A-Za-z0-9_-]{30,}$/);
    const token = link.caminho.split("/").pop();

    const anon = new Cliente(app);
    const info = (await anon.req("GET", `/api/publico/embarque/${token}`)).json();
    expect(info.pontos.length).toBeGreaterThan(5);
    expect(JSON.stringify(info)).not.toMatch(/documento|telefone|email/i);
    const sug = (await anon.req("POST", `/api/publico/embarque/${token}/sugestao`, { hospedagem: "Mercure Convention" })).json();
    const villa = info.pontos.find((p: { nome: string }) => p.nome === "Villa Romana Shopping");
    expect(sug.sugestoes[0].pontoId).toBe(villa.id);
    expect((await anon.req("POST", `/api/publico/embarque/${token}`, { pontoId: villa.id, hospedagem: "Mercure Convention" })).statusCode).toBe(200);

    const fila = (await c.req("GET", `/api/conferencia?de=${saida!.data}&ate=${saida!.data}`)).json();
    const item = fila.find((x: { id: string }) => x.id === r!.id);
    expect(item).toMatchObject({ conferencia: "PENDENTE", hospedagemInformada: "Mercure Convention", ponto: { nome: "Villa Romana Shopping" } });
    expect((await c.req("POST", `/api/reservas/${r!.id}/conferir`, {})).statusCode).toBe(200);
    const conferidas = (await c.req("GET", `/api/conferencia?de=${saida!.data}&ate=${saida!.data}&situacao=CONFERIDA`)).json();
    expect(conferidas.some((x: { id: string; conferidaPor: string }) => x.id === r!.id && !!x.conferidaPor)).toBe(true);

    // Regenerar invalida o link anterior; token inventado dá 404 sem detalhes.
    await c.req("POST", `/api/reservas/${r!.id}/link-embarque`);
    expect((await anon.req("GET", `/api/publico/embarque/${token}`)).statusCode).toBe(404);
    expect((await anon.req("GET", "/api/publico/embarque/tokeninventadotokeninventado")).statusCode).toBe(404);
  });
});

describe("fechamento da lista e mensagens", () => {
  it("fecha em ordem de embarque, gera confirmação simulada por titular e adendo sem duplicar", async () => {
    const c = await logado("admin@bybus.test");
    const toda = (await c.req("GET", "/api/passeios")).json().find((p: { codigo: string }) => p.codigo === "TODA_ILHA");
    const saida = (await c.req("POST", "/api/saidas", { passeioId: toda.id, data: "2027-02-10" })).json();
    const pontos = (await c.req("GET", `/api/passeios/${toda.id}/pontos`)).json();
    const villa = pontos.find((p: { nome: string }) => p.nome === "Villa Romana Shopping");
    const transfer = pontos.find((p: { nome: string }) => p.nome.startsWith("Transfer — Ingleses"));
    const nova = (corpo: Record<string, unknown>) => c.req("POST", `/api/saidas/${saida.id}/reservas`, corpo);
    expect((await nova({ canal: "PAYTOUR", contatoNome: "Titular Ficticio Um", contatoTelefone: "(48) 90000-0001", pontoEmbarqueId: villa.id, passageiros: [{ nome: "Passageira Ficticia Um", categoria: "ADULTO", documentoTipo: "CPF", documento: "529.982.247-25" }] })).statusCode).toBe(200);
    expect((await nova({ canal: "PAYTOUR", contatoNome: "Titular Ficticio Dois", pontoEmbarqueId: transfer.id, passageiros: [{ nome: "Passageiro Ficticio Dois", categoria: "INFANTIL" }] })).statusCode).toBe(200);

    const r1 = (await c.req("POST", `/api/saidas/${saida.id}/fechar`)).json();
    expect(r1.versao).toBe(1);
    expect(r1.texto.indexOf("Transfer — Ingleses")).toBeLessThan(r1.texto.indexOf("Villa Romana")); // ordem de embarque
    expect(r1.texto).not.toMatch(/529|982|90000/); // sem documento nem telefone no grupo
    const msgs = (await c.req("GET", `/api/mensagens?saidaId=${saida.id}`)).json();
    expect(msgs.filter((m: { tipo: string }) => m.tipo === "CONFIRMACAO").map((m: { status: string }) => m.status).sort()).toEqual(["SEM_TELEFONE", "SIMULADA"]);

    const r2 = (await c.req("POST", `/api/saidas/${saida.id}/fechar`)).json();
    expect(r2.versao).toBe(2);
    expect(r2.texto).toContain("LISTA ATUALIZADA (versão 2)");
    expect((await c.req("GET", `/api/mensagens?saidaId=${saida.id}`)).json().filter((m: { tipo: string }) => m.tipo === "CONFIRMACAO")).toHaveLength(2);
    const situacao = (await c.req("GET", "/api/fechamento?data=2027-02-10")).json();
    expect(situacao.whatsapp).toMatchObject({ provedor: "simulado", envioReal: false });
    expect(situacao.saidas.find((s: { saidaId: string }) => s.saidaId === saida.id)).toMatchObject({ versao: 2, reservas: 2, naoConferidas: 2 });

    // Lista fechada: o link (que vai na própria confirmação) ainda vale; a escolha entra no próximo adendo.
    const reserva = (await c.req("GET", `/api/saidas/${saida.id}/reservas`)).json()[0];
    const token = (await c.req("POST", `/api/reservas/${reserva.id}/link-embarque`)).json().caminho.split("/").pop();
    const anon = new Cliente(app);
    const escolha = await anon.req("POST", `/api/publico/embarque/${token}`, { pontoId: villa.id });
    expect(escolha.statusCode).toBe(200);
    expect(escolha.json().aposFechamento).toBe(true);
    const depois = (await c.req("GET", `/api/fechamento?data=${saida.data}`)).json().saidas.find((x: { saidaId: string }) => x.saidaId === saida.id);
    expect(depois.depoisDoFechamento).toBeGreaterThanOrEqual(1);
  });

  it("envio pela Evolution só fora do modo simulado e nunca registra o texto no erro", async () => {
    const { enviarWhatsapp, normalizarDestino } = await import("../src/servicos/whatsapp.js");
    const { lerConfig } = await import("../src/config.js");
    const base = { DATABASE_URL: "postgres://x@y/z", CHAVE_CRIPTOGRAFIA: Buffer.alloc(32).toString("base64") };
    expect(normalizarDestino("(48) 99999-0000")).toBe("5548999990000");
    expect(normalizarDestino("120363000000000000@g.us")).toBe("120363000000000000@g.us");
    expect(normalizarDestino("123")).toBeNull();
    const teste = lerConfig({ ...base, AMBIENTE: "testes", WHATSAPP_PROVEDOR: "evolution", EVOLUTION_URL: "http://evo.local", EVOLUTION_API_KEY: "chave-falsa-123" });
    expect((await enviarWhatsapp(teste, "5548999990000", "oi")).status).toBe("SIMULADA"); // teste não envia sem WHATSAPP_ENVIO_REAL
    const real = lerConfig({ ...base, AMBIENTE: "testes", WHATSAPP_PROVEDOR: "evolution", EVOLUTION_URL: "http://evo.local", EVOLUTION_API_KEY: "chave-falsa-123", WHATSAPP_ENVIO_REAL: "true" });
    const chamadas: string[] = [];
    const falso = (async (url: string, init: RequestInit) => { chamadas.push(`${url} ${init.headers && (init.headers as Record<string, string>).apikey}`); return new Response("{}", { status: 500 }); }) as unknown as typeof fetch;
    const r = await enviarWhatsapp(real, "5548999990000", "texto secreto", falso);
    expect(r).toEqual({ status: "FALHA", provedor: "evolution", erro: "HTTP 500" });
    expect(chamadas[0]).toBe("http://evo.local/message/sendText/bybus chave-falsa-123");
  });
});
