import { Outlet } from "react-router-dom";
import { AbasModulo } from "../../componentes/Pagina";
import { useSessao } from "../../sessao/Sessao";
import type { Permissao } from "../../api/tipos";
import "./financeiro.css";

const ABAS: Array<{ para: string; rotulo: string; fim?: boolean; permissao?: Permissao }> = [
  { para: "/financeiro", rotulo: "Resumo", fim: true },
  { para: "/financeiro/dre", rotulo: "DRE" },
  { para: "/financeiro/pagar", rotulo: "A pagar" },
  { para: "/financeiro/receber", rotulo: "A receber" },
  { para: "/financeiro/extrato", rotulo: "Extrato e conciliação" },
  { para: "/financeiro/cartoes", rotulo: "Cartões" },
  { para: "/financeiro/caixa", rotulo: "Caixa e saldos" },
  { para: "/financeiro/revenda", rotulo: "Revenda" },
  { para: "/financeiro/folha", rotulo: "Folha de pagamento", permissao: "folha:ver" },
  { para: "/financeiro/planilha", rotulo: "Importar planilha" },
  { para: "/financeiro/pendencias", rotulo: "Pendências" },
  { para: "/financeiro/contas", rotulo: "Contas e categorias" },
];

/** Moldura do módulo: título e abas. Cada aba é uma rota própria (menu e atalhos levam direto a ela). */
export function Financeiro() {
  const { pode } = useSessao();
  // A folha (salários) só aparece para quem tem folha:ver.
  const abas = ABAS.filter((a) => !a.permissao || pode(a.permissao));
  return (
    <div className="pagina">
      <AbasModulo rotulo="Financeiro" itens={abas} />
      <Outlet />
    </div>
  );
}
