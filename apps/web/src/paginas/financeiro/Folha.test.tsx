import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { corpoEnviado, renderizar, sessaoFicticia, simularApi } from "../../teste/ajuda";
import { Folha, type RespostaFolha } from "./Folha";

const ver = sessaoFicticia("FOLHA", ["financeiro:ver", "folha:ver"]);
const gerir = sessaoFicticia("FOLHA", ["financeiro:ver", "folha:ver", "folha:gerenciar"], { todasUnidades: true });
const totais = { proventos: 237000, descontos: 33000, liquido: 204000, custoEmpresa: 254200 };
const comLinha: RespostaFolha = {
  competencia: "2026-12",
  linhas: [{ id: "l1", pessoaId: "p1", nome: "Colaboradora Fictícia", funcao: "Recepcionista", observacao: null, valores: { salario: 200000, horasExtras: 15000, valeTransporte: 22000, inss: 18000, impostoRenda: 5000, vale: 10000, fgts: 17200 }, totais }],
  totais: { ...totais, campos: { salario: 200000, horasExtras: 15000, valeTransporte: 22000, inss: 18000, impostoRenda: 5000, vale: 10000, fgts: 17200 } },
  disponiveis: [{ id: "p2", nome: "Motorista Fictício", funcao: "Motorista" }],
  temMesAnterior: true,
};

describe("Financeiro → Folha de pagamento", () => {
  it("quem só vê: tabela com todos os campos, total líquido e custo, sem botões de lançar", async () => {
    simularApi({ "GET /api/financeiro/folha": comLinha });
    renderizar(<Folha />, { sessao: ver });
    const tabela = await screen.findByRole("table");
    for (const t of ["Salário", "Anuênio", "Adicional noturno", "Empréstimo consignado", "INSS", "FGTS", "Sinistros", "Total líquido"]) expect(within(tabela).getByRole("columnheader", { name: t })).toBeInTheDocument();
    const linha = within(tabela).getByRole("row", { name: /Colaboradora Fictícia/ });
    expect(within(linha).getByText("R$ 2.040,00")).toBeInTheDocument();
    expect(within(linha).getByText("R$ 2.542,00")).toBeInTheDocument();
    expect(screen.getByLabelText("Mês/ano")).toHaveAttribute("type", "month");
    expect(screen.queryByRole("button", { name: /Incluir colaborador/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Exportar planilha/ })).toBeInTheDocument();
  });

  it("inclui um colaborador do cadastro com os valores em reais e mostra o líquido antes de salvar", async () => {
    const api = simularApi({ "GET /api/financeiro/folha": comLinha, "POST /api/financeiro/folha": { id: "l2" } });
    renderizar(<Folha />, { sessao: gerir });
    await userEvent.click(await screen.findByRole("button", { name: /Incluir colaborador/ }));
    await userEvent.selectOptions(screen.getByLabelText("Colaborador"), "p2");
    expect(screen.getByLabelText("Função")).toHaveValue("Motorista");
    await userEvent.type(screen.getByLabelText("Salário"), "2.500,00");
    await userEvent.type(screen.getByLabelText("INSS"), "200");
    await userEvent.type(screen.getByLabelText("FGTS"), "200");
    expect(screen.getByText(/Líquido a receber/)).toHaveTextContent("R$ 2.300,00");
    expect(screen.getByText(/Líquido a receber/)).toHaveTextContent("R$ 2.700,00");
    await userEvent.click(screen.getByRole("button", { name: /Salvar/ }));
    expect(corpoEnviado(api, "POST", "/api/financeiro/folha")).toMatchObject({ pessoaId: "p2", funcao: "Motorista", valores: { salario: 250000, inss: 20000, fgts: 20000 } });
  });

  it("mês vazio com folha no mês anterior: oferece copiar", async () => {
    const api = simularApi({ "GET /api/financeiro/folha": { ...comLinha, linhas: [], totais: { proventos: 0, descontos: 0, liquido: 0, custoEmpresa: 0, campos: {} } }, "POST /api/financeiro/folha/copiar": { copiadas: 1 } });
    renderizar(<Folha />, { sessao: gerir });
    await userEvent.click(await screen.findByRole("button", { name: /Copiar do mês anterior/ }));
    expect(corpoEnviado(api, "POST", "/api/financeiro/folha/copiar")).toEqual({ competencia: expect.stringMatching(/^\d{4}-\d{2}$/) });
  });
});
