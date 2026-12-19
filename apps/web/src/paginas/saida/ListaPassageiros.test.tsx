import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Alerta, BlocoManifesto } from "../../api/tipos";
import { BlocoCanceladas, BlocoPassageiros, ordenarAlertas, PainelAlertas, ResumoCobranca } from "./ListaPassageiros";

const linha = (numero: number, nome: string, extra: Partial<BlocoManifesto["linhas"][number]> = {}): BlocoManifesto["linhas"][number] => ({
  numero,
  reservaId: `r${numero}`,
  canal: "VIATOR",
  codigoExterno: `VIA-${numero}`,
  contatoNome: "Titular Ficticio",
  contatoTelefone: "+55 48 90000-0000",
  observacoes: null,
  pagamento: null,
  valorACobrarCentavos: null,
  primeiraDaReserva: true,
  passageiro: { id: `p${numero}`, nome, categoria: "ADULTO", documentoTipo: "CPF", documento: "•••4725", documentoValido: true, embarque: "PENDENTE" },
  ...extra,
});

describe("Lista de passageiros", () => {
  it("bloco sem ponto aparece como A DEFINIR, passageiro sem nome como (a informar), com telefone e sem titular nem código", () => {
    render(<BlocoPassageiros bloco={{ ponto: null, linhas: [linha(7, "")] }} filtro="" />);
    expect(screen.getByRole("heading", { name: /A DEFINIR/ })).toBeInTheDocument();
    const tabela = screen.getByRole("table");
    expect(within(tabela).getByText("(a informar)")).toBeInTheDocument();
    expect(within(tabela).getByText("•••4725")).toBeInTheDocument();
    expect(tabela).toHaveTextContent("+55 48 90000-0000");
    expect(tabela).not.toHaveTextContent("Titular Ficticio");
    expect(tabela).not.toHaveTextContent("VIA-7");
  });

  it("cabeçalho do ponto mostra horário, nome e endereço; busca esconde só na tela", () => {
    const { container } = render(
      <BlocoPassageiros
        bloco={{ ponto: { id: "x", ordem: 50, horario: "08:00", nome: "Villa Romana Shopping", endereco: "Rua Santa Mônica", ehTransfer: false }, linhas: [linha(1, "Ana Exemplo"), linha(2, "Bruno Exemplo")] }}
        filtro="bruno"
      />,
    );
    expect(screen.getByRole("heading", { name: "08:00 — Villa Romana Shopping" })).toBeInTheDocument();
    expect(screen.getByText("Rua Santa Mônica")).toBeInTheDocument();
    const ocultas = container.querySelectorAll("tr.oculto-na-tela");
    expect(ocultas).toHaveLength(1);
    expect(ocultas[0]).toHaveTextContent("Ana Exemplo");
  });

  it("reservas canceladas continuam aparecendo, marcadas como canceladas", () => {
    const l = linha(1, "Carla Exemplo");
    render(
      <BlocoCanceladas
        linhas={[{ reservaId: l.reservaId, canal: l.canal, codigoExterno: l.codigoExterno, contatoNome: l.contatoNome, contatoTelefone: null, pontoNome: "Villa Romana Shopping", passageiro: l.passageiro }]}
        filtro=""
      />,
    );
    expect(screen.getByRole("heading", { name: "Reservas canceladas" })).toBeInTheDocument();
    const tabela = screen.getByRole("table");
    expect(tabela).toHaveTextContent("Carla Exemplo");
    expect(tabela).toHaveTextContent("Reserva cancelada");
    expect(tabela).toHaveTextContent("Villa Romana Shopping");
  });

  it("sem canceladas, o bloco não aparece", () => {
    const { container } = render(<BlocoCanceladas linhas={[]} filtro="" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("alertas críticos primeiro", () => {
    const alertas: Alerta[] = [
      { codigo: "SEM_DOCUMENTO", nivel: "info", mensagem: "i" },
      { codigo: "DECISAO_SUPERVISOR", nivel: "critico", mensagem: "c" },
      { codigo: "SEM_PONTO_EMBARQUE", nivel: "atencao", mensagem: "a" },
    ];
    expect(ordenarAlertas(alertas).map((a) => a.nivel)).toEqual(["critico", "atencao", "info"]);
    render(<PainelAlertas alertas={alertas} />);
    expect(screen.getByRole("heading", { name: /Alertas \(3\)/ })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Crítico");
  });

  it("mostra de quem cobrar no embarque, com o valor só na primeira linha da reserva, e o resumo da cobrança", () => {
    const linhas = [
      linha(1, "Ana Exemplo", { reservaId: "ra", pagamento: "A_PAGAR", valorACobrarCentavos: 38000 }),
      linha(2, "Bruno Exemplo", { reservaId: "ra", pagamento: "A_PAGAR", valorACobrarCentavos: 38000, primeiraDaReserva: false }),
      linha(3, "Carla Exemplo", { reservaId: "rb", pagamento: "PAGO" }),
      linha(4, "Davi Exemplo", { reservaId: "rc" }),
    ];
    render(<><ResumoCobranca blocos={[{ ponto: null, linhas }]} /><BlocoPassageiros bloco={{ ponto: null, linhas }} filtro="" /></>);
    const tabela = within(screen.getByRole("table"));
    expect(tabela.getByRole("row", { name: /Ana Exemplo/ })).toHaveTextContent(/A pagar R\$\s?380,00/);
    expect(tabela.getByRole("row", { name: /Bruno Exemplo/ })).toHaveTextContent("A pagar (mesma reserva)");
    expect(tabela.getByRole("row", { name: /Carla Exemplo/ })).toHaveTextContent("Pago");
    expect(tabela.getByRole("row", { name: /Davi Exemplo/ })).toHaveTextContent("Não informado");
    expect(screen.getByRole("status")).toHaveTextContent(/1 reserva \(nº 1\) · total R\$\s?380,00/);
  });
});
