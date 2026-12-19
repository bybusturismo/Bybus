/**
 * Descritivo da folha de pagamento (dono, 19/12/2026). Valores em centavos.
 * Líquido = proventos − descontos. FGTS é custo da empresa: não sai do salário, entra só no custo.
 * Custo para a empresa = proventos + FGTS (a confirmar com o contador: INSS patronal e outros encargos não estão na planilha do dono).
 */
export const CAMPOS_FOLHA = [
  { chave: "salario", rotulo: "Salário", tipo: "PROVENTO" },
  { chave: "anuenio", rotulo: "Anuênio", tipo: "PROVENTO" },
  { chave: "premio", rotulo: "Prêmio", tipo: "PROVENTO" },
  { chave: "feriado", rotulo: "Feriado", tipo: "PROVENTO" },
  { chave: "horasExtras", rotulo: "Horas extras", tipo: "PROVENTO" },
  { chave: "adicionalHorasExtras", rotulo: "Adicional de horas extras", tipo: "PROVENTO" },
  { chave: "adicionalNoturno", rotulo: "Adicional noturno", tipo: "PROVENTO" },
  { chave: "comissao", rotulo: "Comissão", tipo: "PROVENTO" },
  { chave: "ajudaCusto", rotulo: "Ajuda de custo", tipo: "PROVENTO" },
  { chave: "valeAlimentacao", rotulo: "Vale-alimentação", tipo: "PROVENTO" },
  { chave: "valeTransporte", rotulo: "Vale-transporte", tipo: "PROVENTO" },
  { chave: "descontos", rotulo: "Descontos", tipo: "DESCONTO" },
  { chave: "impostoRenda", rotulo: "Imposto de renda", tipo: "DESCONTO" },
  { chave: "vale", rotulo: "Vale", tipo: "DESCONTO" },
  { chave: "emprestimoPessoal", rotulo: "Empréstimo pessoal", tipo: "DESCONTO" },
  { chave: "emprestimoConsignado", rotulo: "Empréstimo consignado", tipo: "DESCONTO" },
  { chave: "inss", rotulo: "INSS", tipo: "DESCONTO" },
  { chave: "sinistros", rotulo: "Sinistros", tipo: "DESCONTO" },
  { chave: "fgts", rotulo: "FGTS", tipo: "ENCARGO" },
] as const;

export type CampoFolha = (typeof CAMPOS_FOLHA)[number]["chave"];
export type ValoresFolha = Record<CampoFolha, number>;
/** Campos que se repetem todo mês: copiados ao começar o mês seguinte. Os variáveis (horas, prêmio…) começam zerados. */
export const CAMPOS_FIXOS_FOLHA: readonly CampoFolha[] = ["salario", "anuenio", "valeAlimentacao", "valeTransporte", "emprestimoConsignado"];

export function totaisFolha(v: Partial<ValoresFolha>): { proventos: number; descontos: number; liquido: number; custoEmpresa: number } {
  let proventos = 0;
  let descontos = 0;
  let encargos = 0;
  for (const c of CAMPOS_FOLHA) {
    const x = v[c.chave] ?? 0;
    if (c.tipo === "PROVENTO") proventos += x;
    else if (c.tipo === "DESCONTO") descontos += x;
    else encargos += x;
  }
  return { proventos, descontos, liquido: proventos - descontos, custoEmpresa: proventos + encargos };
}

/** "2026-12" → "2026-11" */
export function competenciaAnterior(competencia: string): string {
  const [a, m] = competencia.split("-").map(Number) as [number, number];
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`;
}
