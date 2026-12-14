import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { corpoEnviado, renderizar, sessaoFicticia, simularApi } from "../../teste/ajuda";
import { Facebook, type EstadoMeta, type PainelFacebook } from "./Facebook";

const ver = sessaoFicticia("MKT", ["marketing:ver"]);
const gerenciar = sessaoFicticia("MKT", ["marketing:ver", "marketing:gerenciar"], { todasUnidades: true });

const vazio: PainelFacebook = {
  modo: { conectado: false, real: true, pagina: null }, periodo: { de: "2026-11-15", ate: "2026-12-14" }, atualizadoEm: null,
  resumo: { seguidores: null, variacaoSeguidores: null, alcance: 0, posts: 0, engajamento: 0 }, serie: [], ranking: [],
  melhores: { porDiaSemana: [], porHora: [], melhor: null },
};
const comDados: PainelFacebook = {
  ...vazio, modo: { conectado: true, real: true, pagina: "By Bus (fictícia)" }, atualizadoEm: "2026-12-14T08:30:00.000Z",
  resumo: { seguidores: 5321, variacaoSeguidores: 21, alcance: 1800, posts: 2, engajamento: 144 },
  serie: [{ data: "2026-12-13", seguidores: 5300, alcance: 900 }, { data: "2026-12-14", seguidores: 5321, alcance: 900 }],
  ranking: [{ id: "f1", texto: "Pôr do sol (fictício)", link: "https://facebook.example/p/1", publicadoEm: "2026-12-13T21:00:00.000Z", reacoes: 120, comentarios: 9, compartilhamentos: 4, engajamento: 133 }],
};
const semApp: EstadoMeta = { app: null, retorno: "https://gestao.exemplo.test/api/marketing/meta/retorno", conectado: null, instagramPeloServidor: false, escolher: null };

describe("aba Facebook do Marketing", () => {
  it("quem só vê: números, ranking e nenhum botão de conexão", async () => {
    simularApi({ "GET /api/marketing/facebook": comDados });
    renderizar(<Facebook />, { sessao: ver });
    const faixa = within(await screen.findByLabelText("Números do período"));
    expect(faixa.getByText("5.321")).toBeInTheDocument();
    expect(faixa.getByText("+21 no período")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pôr do sol (fictício)" })).toHaveAttribute("href", "https://facebook.example/p/1");
    expect(screen.queryByText(/Conectar Facebook e Instagram/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Atualizar agora/ })).not.toBeInTheDocument();
  });

  it("passo 1: mostra o endereço de retorno e envia ID e chave secreta", async () => {
    const api = simularApi({
      "GET /api/marketing/facebook": vazio,
      "GET /api/marketing/meta/conexao": semApp,
      "PUT /api/marketing/meta/app": { appId: "123456789012345", nome: "App fictício" },
    });
    renderizar(<Facebook />, { sessao: gerenciar });
    expect(await screen.findByText("https://gestao.exemplo.test/api/marketing/meta/retorno")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Conectar com Facebook/ })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("ID do app"), "123456789012345");
    await userEvent.type(screen.getByLabelText("Chave secreta do app"), "0123456789abcdef0123456789abcdef");
    expect(screen.getByLabelText("Chave secreta do app")).toHaveAttribute("type", "password");
    await userEvent.click(screen.getByRole("button", { name: /Salvar e conferir/ }));
    expect(corpoEnviado(api, "PUT", "/api/marketing/meta/app")).toEqual({ appId: "123456789012345", segredo: "0123456789abcdef0123456789abcdef" });
  });

  it("volta com várias Páginas: escolhe a da By Bus", async () => {
    const api = simularApi({
      "GET /api/marketing/facebook": vazio,
      "GET /api/marketing/meta/conexao": { ...semApp, app: { appId: "123456789012345", nome: "App fictício" }, escolher: [{ id: "100000000000001", nome: "By Bus (fictícia)", instagram: "bybus_ficticio" }, { id: "100000000000002", nome: "Outra (fictícia)", instagram: null }] },
      "POST /api/marketing/meta/pagina": { pagina: "By Bus (fictícia)", instagram: "bybus_ficticio" },
    });
    renderizar(<Facebook />, { sessao: gerenciar, rota: "/marketing/facebook?meta=escolher" });
    expect(await screen.findByText(/escolha abaixo qual é a da By Bus/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "By Bus (fictícia)" }));
    expect(corpoEnviado(api, "POST", "/api/marketing/meta/pagina")).toEqual({ paginaId: "100000000000001" });
  });

  it("erro na volta do Facebook vira mensagem simples", async () => {
    simularApi({ "GET /api/marketing/facebook": vazio, "GET /api/marketing/meta/conexao": semApp });
    renderizar(<Facebook />, { sessao: gerenciar, rota: "/marketing/facebook?meta=erro&codigo=META_SEM_PAGINA" });
    expect(await screen.findByText(/não administra nenhuma Página/)).toBeInTheDocument();
  });

  it("conectado: mostra Página e Instagram e permite atualizar", async () => {
    const api = simularApi({
      "GET /api/marketing/facebook": comDados,
      "GET /api/marketing/meta/conexao": { ...semApp, app: { appId: "123456789012345", nome: null }, conectado: { pagina: "By Bus (fictícia)", instagram: "bybus_ficticio", instagramLigado: true, conectadoEm: "2026-12-14T12:00:00.000Z" } },
      "POST /api/marketing/facebook/atualizar": { facebook: { executou: true, falhas: [] }, instagram: { executou: true, falhas: [] } },
    });
    renderizar(<Facebook />, { sessao: gerenciar });
    expect(await screen.findByText(/Conectado: By Bus \(fictícia\) e @bybus_ficticio/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: /Atualizar agora/ }));
    expect(await screen.findByText("Facebook e Instagram atualizados.")).toBeInTheDocument();
    expect(api.mock.calls.some(([u, i]) => String(u) === "/api/marketing/facebook/atualizar" && i?.method === "POST")).toBe(true);
  });
});
