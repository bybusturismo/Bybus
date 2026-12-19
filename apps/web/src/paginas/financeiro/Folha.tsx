import { useState } from "react";
import { CAMPOS_FOLHA, totaisFolha, type CampoFolha } from "@bybus/core";
import { api, mensagemDeErro } from "../../api/cliente";
import { Aviso, Carregando, ErroCarga, Vazio } from "../../componentes/Estados";
import { Icone } from "../../componentes/Icone";
import { Confirmar, Modal } from "../../componentes/Modal";
import { CabecalhoPagina, FaixaNumeros } from "../../componentes/Pagina";
import { useNotificar } from "../../componentes/Notificacoes";
import { useSessao } from "../../sessao/Sessao";
import { baixarCsv, gerarCsv } from "../../util/csv";
import { centavosDeTexto, formatarMoeda, hojeIso, nomeMes, textoDeCentavos } from "../../util/formato";
import { useCarregar } from "../../util/useCarregar";

type Valores = Partial<Record<CampoFolha, number>>;
interface Totais { proventos: number; descontos: number; liquido: number; custoEmpresa: number }
export interface LinhaFolha { id: string; pessoaId: string; nome: string; funcao: string | null; observacao: string | null; valores: Valores; totais: Totais }
export interface RespostaFolha {
  competencia: string;
  linhas: LinhaFolha[];
  totais: Totais & { campos: Valores };
  disponiveis: Array<{ id: string; nome: string; funcao: string | null }>;
  temMesAnterior: boolean;
}

const dinheiro = (c: number | undefined) => (c ? formatarMoeda(c) : "—");

/** Formulário de uma linha: colaborador (só ao incluir), função e todos os campos em reais. */
function FormLinha({ linha, disponiveis, competencia, aoSalvar, aoFechar }: {
  linha: LinhaFolha | null; disponiveis: RespostaFolha["disponiveis"]; competencia: string; aoSalvar: () => Promise<void>; aoFechar: () => void;
}) {
  const [pessoaId, setPessoaId] = useState("");
  const [funcao, setFuncao] = useState(linha?.funcao ?? "");
  const [observacao, setObservacao] = useState(linha?.observacao ?? "");
  const [textos, setTextos] = useState<Record<string, string>>(() => Object.fromEntries(CAMPOS_FOLHA.map((c) => [c.chave, textoDeCentavos(linha?.valores[c.chave] ?? null)])));
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const valores: Valores = {};
  const invalidos: string[] = [];
  for (const c of CAMPOS_FOLHA) {
    const v = centavosDeTexto(textos[c.chave] ?? "");
    if (v === null) continue;
    if (Number.isNaN(v) || v < 0) invalidos.push(c.rotulo); else valores[c.chave] = v;
  }
  const t = totaisFolha(valores);

  async function salvar() {
    setErro(null);
    if (!linha && !pessoaId) return setErro("Escolha o colaborador.");
    if (invalidos.length) return setErro(`Valor inválido em: ${invalidos.join(", ")}.`);
    setOcupado(true);
    try {
      const corpo = { funcao: funcao.trim() || null, observacao: observacao.trim() || null, valores };
      if (linha) await api.put(`/api/financeiro/folha/${linha.id}`, corpo);
      else await api.post("/api/financeiro/folha", { ...corpo, competencia, pessoaId });
      await aoSalvar();
    } catch (e) { setErro(mensagemDeErro(e)); } finally { setOcupado(false); }
  }

  const grupo = (tipo: string, titulo: string) => (
    <fieldset className="folha-grupo">
      <legend>{titulo}</legend>
      <div className="folha-campos">
        {CAMPOS_FOLHA.filter((c) => c.tipo === tipo).map((c) => (
          <div className="campo" key={c.chave}>
            <label htmlFor={`fo-${c.chave}`}>{c.rotulo}</label>
            <input id={`fo-${c.chave}`} inputMode="decimal" placeholder="0,00" value={textos[c.chave] ?? ""} onChange={(e) => setTextos((x) => ({ ...x, [c.chave]: e.target.value }))} />
          </div>
        ))}
      </div>
    </fieldset>
  );

  return (
    <Modal aberto titulo={linha ? `Folha de ${linha.nome}` : "Incluir colaborador na folha"} aoFechar={aoFechar} largura="larga"
      rodape={<>
        <button type="button" className="botao botao--secundario" onClick={aoFechar}>Cancelar</button>
        <button type="button" className="botao botao--primario" disabled={ocupado} onClick={() => void salvar()}><Icone nome="check" /> {ocupado ? "Salvando…" : "Salvar"}</button>
      </>}>
      {erro && <Aviso tipo="erro">{erro}</Aviso>}
      <div className="folha-campos">
        {!linha && (
          <div className="campo">
            <label htmlFor="fo-pessoa">Colaborador</label>
            <select id="fo-pessoa" value={pessoaId} onChange={(e) => { setPessoaId(e.target.value); setFuncao(disponiveis.find((p) => p.id === e.target.value)?.funcao ?? ""); }}>
              <option value="">Escolha…</option>
              {disponiveis.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
            </select>
            {disponiveis.length === 0 && <p className="campo__ajuda">Todos os colaboradores ativos já estão na folha deste mês. Para incluir alguém novo, cadastre em Guias e colaboradores.</p>}
          </div>
        )}
        <div className="campo">
          <label htmlFor="fo-funcao">Função</label>
          <input id="fo-funcao" maxLength={80} value={funcao} onChange={(e) => setFuncao(e.target.value)} />
        </div>
      </div>
      {grupo("PROVENTO", "Proventos (somam)")}
      {grupo("DESCONTO", "Descontos (subtraem)")}
      {grupo("ENCARGO", "Encargo da empresa (não sai do salário)")}
      <div className="campo">
        <label htmlFor="fo-obs">Observação</label>
        <input id="fo-obs" maxLength={500} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
      </div>
      <p className="folha-resumo" aria-live="polite">
        Líquido a receber: <strong>{formatarMoeda(t.liquido)}</strong> · Custo para a empresa: <strong>{formatarMoeda(t.custoEmpresa)}</strong>
      </p>
    </Modal>
  );
}

export function Folha() {
  const { pode } = useSessao();
  const gerente = pode("folha:gerenciar");
  const notificar = useNotificar();
  const [mes, setMes] = useState(hojeIso().slice(0, 7));
  const [editando, setEditando] = useState<LinhaFolha | "nova" | null>(null);
  const [excluir, setExcluir] = useState<LinhaFolha | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const folha = useCarregar((s) => api.get<RespostaFolha>(`/api/financeiro/folha?competencia=${mes}`, s), [mes]);
  const f = folha.dados;

  async function copiar() {
    setOcupado(true);
    try {
      const r = await api.post<{ copiadas: number }>("/api/financeiro/folha/copiar", { competencia: mes });
      notificar(`${r.copiadas} colaborador(es) trazido(s) do mês anterior. Confira e complete os valores do mês.`, "sucesso");
      await folha.recarregar();
    } catch (e) { notificar(mensagemDeErro(e), "erro"); } finally { setOcupado(false); }
  }
  async function confirmarExclusao() {
    if (!excluir) return;
    setOcupado(true);
    try { await api.delete(`/api/financeiro/folha/${excluir.id}`); setExcluir(null); await folha.recarregar(); }
    catch (e) { notificar(mensagemDeErro(e), "erro"); } finally { setOcupado(false); }
  }
  function exportar() {
    if (!f) return;
    const real = (c: number | undefined) => ((c ?? 0) / 100).toFixed(2).replace(".", ",");
    const cab = ["Mês/ano", "Nome", "Função", ...CAMPOS_FOLHA.map((c) => c.rotulo), "Total líquido", "Custo para a empresa"];
    const linhas = f.linhas.map((l) => [mes.split("-").reverse().join("/"), l.nome, l.funcao ?? "", ...CAMPOS_FOLHA.map((c) => real(l.valores[c.chave])), real(l.totais.liquido), real(l.totais.custoEmpresa)]);
    linhas.push(["", "TOTAL", "", ...CAMPOS_FOLHA.map((c) => real(f.totais.campos[c.chave])), real(f.totais.liquido), real(f.totais.custoEmpresa)]);
    baixarCsv(`folha-${mes}.csv`, gerarCsv(cab, linhas));
  }

  return (
    <>
      <CabecalhoPagina
        titulo="Folha de pagamento"
        descricao="Descritivo da folha por mês: proventos, descontos, líquido de cada colaborador e custo para a empresa."
        filtros={<div className="campo campo--linha"><label htmlFor="folha-mes">Mês/ano</label><input id="folha-mes" type="month" value={mes} onChange={(e) => e.target.value && setMes(e.target.value)} /></div>}
        acoes={<>
          {f && f.linhas.length > 0 && <button type="button" className="botao botao--secundario" onClick={exportar}><Icone nome="baixar" /> Exportar planilha</button>}
          {gerente && <button type="button" className="botao botao--primario" onClick={() => setEditando("nova")}><Icone nome="mais" /> Incluir colaborador</button>}
        </>}
      />
      {folha.carregando && !f ? <Carregando /> : folha.erro && !f ? <ErroCarga mensagem={folha.erro} tentarDeNovo={folha.recarregar} /> : f && (
        <>
          {gerente && f.temMesAnterior && f.linhas.length === 0 && (
            <Aviso tipo="info" titulo={`Começar ${nomeMes(mes)}`}>
              Traga os colaboradores do mês anterior com os valores fixos (salário, anuênio, vales e consignado); os variáveis começam zerados.{" "}
              <button type="button" className="botao botao--secundario botao--pequeno" disabled={ocupado} onClick={() => void copiar()}><Icone nome="desfazer" /> Copiar do mês anterior</button>
            </Aviso>
          )}
          {f.linhas.length === 0 ? (
            <Vazio titulo={`Nenhum colaborador na folha de ${nomeMes(mes)}.`}>{gerente ? "Use “Incluir colaborador”." : null}</Vazio>
          ) : (
            <>
              <FaixaNumeros rotulo="Totais do mês" itens={[
                { rotulo: "Colaboradores", valor: String(f.linhas.length) },
                { rotulo: "Proventos", valor: formatarMoeda(f.totais.proventos) },
                { rotulo: "Descontos", valor: formatarMoeda(f.totais.descontos) },
                { rotulo: "Total líquido", valor: formatarMoeda(f.totais.liquido) },
                { rotulo: "Custo para a empresa", valor: formatarMoeda(f.totais.custoEmpresa), detalhe: "proventos + FGTS" },
              ]} />
              <div className="tabela-rolagem">
                <table className="tabela tabela--compacta folha-tabela">
                  <caption className="visualmente-oculto">Folha de pagamento de {nomeMes(mes)}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Nome</th><th scope="col">Função</th>
                      {CAMPOS_FOLHA.map((c) => <th key={c.chave} scope="col" className={`num folha-col--${c.tipo.toLowerCase()}`}>{c.rotulo}</th>)}
                      <th scope="col" className="num">Total líquido</th><th scope="col" className="num">Custo empresa</th>
                      {gerente && <th scope="col"><span className="visualmente-oculto">Ações</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {f.linhas.map((l) => (
                      <tr key={l.id}>
                        <th scope="row">{l.nome}{l.observacao && <><br /><span className="texto-fraco">{l.observacao}</span></>}</th>
                        <td>{l.funcao ?? "—"}</td>
                        {CAMPOS_FOLHA.map((c) => <td key={c.chave} className="num">{dinheiro(l.valores[c.chave])}</td>)}
                        <td className="num"><strong>{formatarMoeda(l.totais.liquido)}</strong></td>
                        <td className="num">{formatarMoeda(l.totais.custoEmpresa)}</td>
                        {gerente && (
                          <td className="acoes-linha">
                            <button type="button" className="botao botao--secundario botao--pequeno" onClick={() => setEditando(l)} aria-label={`Editar ${l.nome}`}><Icone nome="lista" /> Editar</button>
                            <button type="button" className="botao botao--perigo botao--pequeno" onClick={() => setExcluir(l)} aria-label={`Excluir ${l.nome} da folha`}><Icone nome="x" /></button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row" colSpan={2}>Total</th>
                      {CAMPOS_FOLHA.map((c) => <td key={c.chave} className="num">{dinheiro(f.totais.campos[c.chave])}</td>)}
                      <td className="num"><strong>{formatarMoeda(f.totais.liquido)}</strong></td>
                      <td className="num"><strong>{formatarMoeda(f.totais.custoEmpresa)}</strong></td>
                      {gerente && <td />}
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="texto-fraco">Total líquido = proventos − descontos. O FGTS não sai do salário: entra só no custo para a empresa.</p>
            </>
          )}
          {editando && (
            <FormLinha linha={editando === "nova" ? null : editando} disponiveis={f.disponiveis} competencia={mes} aoFechar={() => setEditando(null)}
              aoSalvar={async () => { setEditando(null); notificar("Folha salva.", "sucesso"); await folha.recarregar(); }} />
          )}
          <Confirmar aberto={!!excluir} titulo="Excluir da folha" perigo ocupado={ocupado} textoConfirmar="Excluir"
            mensagem={excluir ? `Tirar ${excluir.nome} da folha de ${nomeMes(mes)}? Os valores lançados neste mês serão apagados.` : ""}
            aoConfirmar={() => void confirmarExclusao()} aoFechar={() => setExcluir(null)} />
        </>
      )}
    </>
  );
}
