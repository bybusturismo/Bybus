import { useMemo, useState } from "react";
import { ROTULO_TIPO_ABASTECIMENTO, TIPOS_ABASTECIMENTO, type TipoAbastecimento } from "@bybus/core";
import { aplicarColunas, CabecalhoFiltro, VAZIO, type DefinicaoColuna, type EstadoColunas } from "../../componentes/FiltroColuna";
import { api, mensagemDeErro, qs } from "../../api/cliente";
import { Aviso, Carregando, ErroCarga, Vazio } from "../../componentes/Estados";
import { Icone } from "../../componentes/Icone";
import { useNotificar } from "../../componentes/Notificacoes";
import { useSessao } from "../../sessao/Sessao";
import { centavosDeTexto, formatarData, formatarMoeda, hojeIso, somarDias } from "../../util/formato";
import { useCarregar } from "../../util/useCarregar";
import { CabecalhoFrota, FormModal, formatarKm, numeroDeTexto, SeletorVeiculo } from "./comum";
import { ConfigPagamentoCombustivel, EnviarFotoCupom, PendentesAbastecimento } from "./AbastecimentoFoto";
import { FORMAS_PAGAMENTO_COMBUSTIVEL, ROTULO_FORMA_COMBUSTIVEL, type FormaPagamentoCombustivel } from "@bybus/core";
import type { Abastecimento, ResumoAbastecimento, VeiculoChecklist } from "./tipos";

interface Resposta {
  itens: Abastecimento[];
  resumo: ResumoAbastecimento[];
}

const dec = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

/** Filtro e classificação por coluna, como no Excel (dono, 13/11/2026). */
type ColunaAbast = "data" | "veiculo" | "servico" | "km" | "litros" | "valor" | "kml" | "posto" | "pagamento";
const COLUNAS_ABAST: Record<ColunaAbast, DefinicaoColuna<Abastecimento>> = {
  data: { valor: (a) => formatarData(a.data), ordenar: (a) => a.data },
  veiculo: { valor: (a) => a.placa },
  servico: { valor: (a) => ROTULO_TIPO_ABASTECIMENTO[a.tipo ?? "COMBUSTIVEL"] },
  km: { valor: (a) => formatarKm(a.km), ordenar: (a) => a.km },
  litros: { valor: (a) => dec(a.litros), ordenar: (a) => a.litros },
  valor: { valor: (a) => formatarMoeda(a.valorCentavos), ordenar: (a) => a.valorCentavos },
  kml: { valor: (a) => (a.kml == null ? VAZIO : `${dec(a.kml)}${a.alerta ? (a.alerta === "ALTO" ? " · gasto alto" : " · conferir") : ""}`), ordenar: (a) => a.kml ?? -1 },
  posto: { valor: (a) => a.posto ?? VAZIO },
  // filtro "Pago sim/não" (dono, 03/12/2026)
  pagamento: { valor: (a) => (a.pago ? "Pago" : "Não pago") },
};
const NUMERO = { asc: "Do menor para o maior", desc: "Do maior para o menor" };

function FormAbastecimento({ veiculos, aoFechar, aoSalvo }: { veiculos: VeiculoChecklist[]; aoFechar: () => void; aoSalvo: (a: Abastecimento) => Promise<void> }) {
  const [veiculoId, setVeiculoId] = useState(veiculos[0]?.id ?? "");
  const [data, setData] = useState(hojeIso());
  const [km, setKm] = useState("");
  const [litros, setLitros] = useState("");
  const [valor, setValor] = useState("");
  const [posto, setPosto] = useState("");
  const [cheio, setCheio] = useState(true);
  const [tipo, setTipo] = useState<TipoAbastecimento>("COMBUSTIVEL");
  const [forma, setForma] = useState<FormaPagamentoCombustivel | "">("");
  const [gerarConta, setGerarConta] = useState(true);
  const combustivel = tipo === "COMBUSTIVEL";
  const atual = veiculos.find((v) => v.id === veiculoId);
  async function enviar() {
    const k = numeroDeTexto(km);
    const l = numeroDeTexto(litros, true);
    const v = centavosDeTexto(valor);
    if (!veiculoId) throw new Error("Escolha o veículo.");
    if (k == null || Number.isNaN(k)) throw new Error("Informe o km do hodômetro.");
    if (l == null || Number.isNaN(l) || l <= 0) throw new Error(combustivel ? "Informe os litros abastecidos (ex.: 45,5)." : "Informe a quantidade em litros (ex.: 5).");
    if (v == null || Number.isNaN(v)) throw new Error("Informe o valor total em reais (ex.: 1.234,56).");
    const salvo = await api.post<Abastecimento>("/api/frota/abastecimentos", { veiculoId, data, km: k, litros: l, valorCentavos: v, posto: posto.trim() || null, tanqueCheio: combustivel ? cheio : false, tipo, formaPagamento: forma || null, gerarConta });
    await aoSalvo(salvo);
  }
  return (
    <FormModal titulo="Novo abastecimento" aoFechar={aoFechar} aoEnviar={enviar}>
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="fa-tipo">Serviço</label>
          <select id="fa-tipo" value={tipo} onChange={(e) => setTipo(e.target.value as TipoAbastecimento)}>
            {TIPOS_ABASTECIMENTO.map((t) => <option key={t} value={t}>{ROTULO_TIPO_ABASTECIMENTO[t]}</option>)}
          </select>
        </div>
        <div className="campo"><label htmlFor="fa-veiculo">Veículo</label><SeletorVeiculo id="fa-veiculo" valor={veiculoId} aoMudar={setVeiculoId} veiculos={veiculos} /></div>
        <div className="campo"><label htmlFor="fa-data">Data</label><input id="fa-data" type="date" value={data} onChange={(e) => setData(e.target.value)} /></div>
        <div className="campo">
          <label htmlFor="fa-km">Km do hodômetro</label>
          <input id="fa-km" inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value)} />
          {atual && <span className="campo__ajuda">Km atual: {formatarKm(atual.kmAtual)}. Pode repetir o km de outro lançamento do mesmo cupom.</span>}
        </div>
        <div className="campo"><label htmlFor="fa-litros">{combustivel ? "Litros" : "Quantidade (litros)"}</label><input id="fa-litros" inputMode="decimal" value={litros} onChange={(e) => setLitros(e.target.value)} /></div>
        <div className="campo"><label htmlFor="fa-valor">Valor total (R$)</label><input id="fa-valor" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="0,00" /></div>
        <div className="campo"><label htmlFor="fa-posto">Posto</label><input id="fa-posto" value={posto} maxLength={120} onChange={(e) => setPosto(e.target.value)} /></div>
        <div className="campo">
          <label htmlFor="fa-forma">Pagamento</label>
          <select id="fa-forma" value={forma} onChange={(e) => setForma(e.target.value as FormaPagamentoCombustivel | "")}>
            <option value="">Padrão da praça</option>
            {FORMAS_PAGAMENTO_COMBUSTIVEL.map((f) => <option key={f} value={f}>{ROTULO_FORMA_COMBUSTIVEL[f]}</option>)}
          </select>
        </div>
      </div>
      <label className="interruptor"><input type="checkbox" checked={gerarConta} onChange={(e) => setGerarConta(e.target.checked)} /> Lançar a conta a pagar no Financeiro</label>
      {combustivel && <label className="interruptor"><input type="checkbox" checked={cheio} onChange={(e) => setCheio(e.target.checked)} /> Completou o tanque (necessário para calcular km/l)</label>}
      {combustivel && <p className="texto-fraco">Cupom com duas linhas de combustível? Lance cada linha com o mesmo km: o km/l soma os litros.</p>}
    </FormModal>
  );
}

export function AbastecimentoPagina() {
  const { pode } = useSessao();
  const podeEditar = pode("frota:gerenciar");
  const podeVer = pode("frota:ver");
  const podeMandarFoto = podeEditar || pode("frota:checklist");
  const notificar = useNotificar();
  // a mesma lista serve ao motorista (só checklist) e a quem gerencia: placas ativas da praça
  const veiculos = useCarregar((s) => api.get<VeiculoChecklist[]>("/api/frota/checklist/veiculos", s), []);
  const [foto, setFoto] = useState(false);
  const [chavePend, setChavePend] = useState(0);
  const [veiculoId, setVeiculoId] = useState("");
  const [de, setDe] = useState(somarDias(hojeIso(), -90));
  const [ate, setAte] = useState(hojeIso());
  const [novo, setNovo] = useState(false);
  const [editando, setEditando] = useState<Abastecimento | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const dados = useCarregar((sinal) => (podeVer ? api.get<Resposta>(`/api/frota/abastecimentos${qs({ veiculoId, de, ate })}`, sinal) : Promise.resolve({ itens: [], resumo: [] })), [veiculoId, de, ate, podeVer]);
  const r = dados.dados;
  const [colunas, setColunas] = useState<EstadoColunas<ColunaAbast>>({ ordem: null, selecionados: {} });
  const visiveis = useMemo(() => (r ? aplicarColunas(r.itens, COLUNAS_ABAST, colunas) : []), [r, colunas]);
  const filtrando = Object.keys(colunas.selecionados).length > 0;

  async function excluir(a: Abastecimento) {
    if (!window.confirm(`Excluir o abastecimento de ${formatarData(a.data)} de ${a.placa}?`)) return;
    try {
      await api.delete(`/api/frota/abastecimentos/${a.id}`);
      notificar("Abastecimento excluído.");
      await dados.recarregar();
    } catch (x) {
      setErro(mensagemDeErro(x));
    }
  }

  return (
    <div className="pagina">
      <CabecalhoFrota
        titulo="Abastecimento"
        descricao="Litros, valor e km de cada abastecimento. O km/l é calculado entre tanques cheios e o consumo fora da média gera alerta."
        acoes={<>
          {podeMandarFoto && <button type="button" className="botao botao--primario" onClick={() => setFoto(true)}><Icone nome="camera" /> Enviar foto do cupom</button>}
          {podeEditar && <button type="button" className="botao botao--secundario" onClick={() => setNovo(true)} disabled={!veiculos.dados?.length}><Icone nome="mais" /> Novo abastecimento</button>}
        </>}
      />
      <PendentesAbastecimento key={chavePend} veiculos={veiculos.dados ?? []} aoMudar={async () => { await dados.recarregar(); }} />
      {podeEditar && <ConfigPagamentoCombustivel />}
      {!podeVer && <p className="texto-fraco">Mande a foto do cupom logo depois de abastecer. A equipe da frota confere e o Financeiro paga.</p>}
      {podeVer && <div className="filtros">
        <div className="campo campo--linha"><label htmlFor="fab-veiculo">Veículo</label><SeletorVeiculo id="fab-veiculo" valor={veiculoId} aoMudar={setVeiculoId} veiculos={veiculos.dados ?? []} vazio="Todos" /></div>
        <div className="campo campo--linha"><label htmlFor="fab-de">De</label><input id="fab-de" type="date" value={de} onChange={(e) => setDe(e.target.value)} /></div>
        <div className="campo campo--linha"><label htmlFor="fab-ate">Até</label><input id="fab-ate" type="date" value={ate} onChange={(e) => setAte(e.target.value)} /></div>
      </div>}
      {erro && <Aviso tipo="erro">{erro}</Aviso>}
      {aviso && <Aviso tipo="atencao" titulo="Consumo fora da média">{aviso}</Aviso>}
      {!podeVer ? null : dados.carregando && !r ? <Carregando /> : dados.erro ? <ErroCarga mensagem={dados.erro} tentarDeNovo={dados.recarregar} /> : r && (
        <>
          {r.resumo.length > 0 && (
            <section className="cartao" aria-labelledby="fab-resumo">
              <h2 id="fab-resumo">Resumo do período</h2>
              <div className="tabela-rolagem">
                <table className="tabela">
                  <thead><tr><th>Veículo</th><th className="frota-numero">Litros</th><th className="frota-numero">Gasto</th><th className="frota-numero">Média km/l</th><th>Alertas</th></tr></thead>
                  <tbody>
                    {r.resumo.map((x) => (
                      <tr key={x.veiculoId}>
                        <td><strong>{x.placa}</strong>{x.apelido && <> · {x.apelido}</>}</td>
                        <td className="frota-numero">{dec(x.litros)}</td>
                        <td className="frota-numero">{formatarMoeda(x.valorCentavos)}</td>
                        <td className="frota-numero">{x.mediaKml == null ? "—" : dec(x.mediaKml)}</td>
                        <td>{x.alertas ? <span className="etiqueta etiqueta--atencao">{x.alertas} fora da média</span> : <span className="texto-fraco">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {r.itens.length === 0 ? <Vazio titulo="Nenhum abastecimento no período." /> : (
            <div className="tabela-rolagem">
              <table className="tabela">
                <caption className="visualmente-oculto">Abastecimentos</caption>
                <thead><tr>
                  <CabecalhoFiltro coluna="data" rotulo="Data" linhas={r.itens} definicao={COLUNAS_ABAST.data} estado={colunas} mudar={setColunas} textos={{ asc: "Mais antigo primeiro", desc: "Mais recente primeiro" }} />
                  <CabecalhoFiltro coluna="veiculo" rotulo="Veículo" linhas={r.itens} definicao={COLUNAS_ABAST.veiculo} estado={colunas} mudar={setColunas} />
                  <CabecalhoFiltro coluna="servico" rotulo="Serviço" linhas={r.itens} definicao={COLUNAS_ABAST.servico} estado={colunas} mudar={setColunas} />
                  <CabecalhoFiltro coluna="km" rotulo="Km" linhas={r.itens} definicao={COLUNAS_ABAST.km} estado={colunas} mudar={setColunas} className="frota-numero" textos={NUMERO} />
                  <CabecalhoFiltro coluna="litros" rotulo="Litros" linhas={r.itens} definicao={COLUNAS_ABAST.litros} estado={colunas} mudar={setColunas} className="frota-numero" textos={NUMERO} />
                  <CabecalhoFiltro coluna="valor" rotulo="Valor" linhas={r.itens} definicao={COLUNAS_ABAST.valor} estado={colunas} mudar={setColunas} className="frota-numero" textos={NUMERO} />
                  <CabecalhoFiltro coluna="kml" rotulo="km/l" linhas={r.itens} definicao={COLUNAS_ABAST.kml} estado={colunas} mudar={setColunas} className="frota-numero" textos={NUMERO} />
                  <CabecalhoFiltro coluna="posto" rotulo="Posto" linhas={r.itens} definicao={COLUNAS_ABAST.posto} estado={colunas} mudar={setColunas} />
                  <CabecalhoFiltro coluna="pagamento" rotulo="Pagamento" linhas={r.itens} definicao={COLUNAS_ABAST.pagamento} estado={colunas} mudar={setColunas} />
                  {podeEditar && <th><span className="visualmente-oculto">Ações</span></th>}
                </tr></thead>
                <tbody>
                  {visiveis.map((a) => (
                    <tr key={a.id}>
                      <td className="sem-quebra">{formatarData(a.data)}</td>
                      <td><strong>{a.placa}</strong></td>
                      <td>{a.tipo && a.tipo !== "COMBUSTIVEL" ? <span className="etiqueta etiqueta--neutra">{ROTULO_TIPO_ABASTECIMENTO[a.tipo]}</span> : ROTULO_TIPO_ABASTECIMENTO.COMBUSTIVEL}</td>
                      <td className="frota-numero">{formatarKm(a.km)}</td>
                      <td className="frota-numero">{dec(a.litros)}{!a.tanqueCheio && <span className="texto-fraco"> (parcial)</span>}</td>
                      <td className="frota-numero">{formatarMoeda(a.valorCentavos)}</td>
                      <td className="frota-numero">
                        {a.kml == null ? "—" : dec(a.kml)}
                        {a.alerta && <> <span className={`etiqueta ${a.alerta === "ALTO" ? "etiqueta--perigo" : "etiqueta--atencao"}`}>{a.alerta === "ALTO" ? "Gasto alto" : "Conferir"}</span></>}
                      </td>
                      <td>{a.posto ?? <span className="texto-fraco">—</span>}</td>
                      <td><SituacaoPagamento a={a} /></td>
                      {podeEditar && <td><div className="fin-acoes">
                        <button type="button" className="botao botao--secundario botao--pequeno" onClick={() => setEditando(a)} aria-label={`Editar abastecimento de ${formatarData(a.data)} de ${a.placa}`}>Editar</button>
                        <button type="button" className="botao botao--perigo botao--pequeno" onClick={() => void excluir(a)} aria-label={`Excluir abastecimento de ${formatarData(a.data)} de ${a.placa}`}>Excluir</button>
                      </div></td>}
                    </tr>
                  ))}
                </tbody>
                {filtrando && (
                  <tfoot>
                    <tr className="fin-total">
                      <td colSpan={4}>{visiveis.length} de {r.itens.length} abastecimento(s) no filtro das colunas</td>
                      <td className="frota-numero">{dec(visiveis.reduce((t, a) => t + a.litros, 0))}</td>
                      <td className="frota-numero">{formatarMoeda(visiveis.reduce((t, a) => t + a.valorCentavos, 0))}</td>
                      <td colSpan={podeEditar ? 4 : 3} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </>
      )}
      {foto && veiculos.dados && (
        <EnviarFotoCupom
          veiculos={veiculos.dados}
          aoFechar={() => setFoto(false)}
          aoEnviado={async (p) => {
            notificar(p.faltas.length ? `Foto enviada. Falta: ${p.faltas.join(", ")} (completa na conferência).` : "Foto enviada: fica pendente até a conferência.");
            setChavePend((n) => n + 1);
          }}
        />
      )}
      {editando && veiculos.dados && (
        <FormEditarAbastecimento
          a={editando}
          veiculos={veiculos.dados}
          aoFechar={() => setEditando(null)}
          aoSalvo={async () => { notificar("Abastecimento alterado."); await dados.recarregar(); }}
        />
      )}
      {novo && veiculos.dados && (
        <FormAbastecimento
          veiculos={veiculos.dados}
          aoFechar={() => setNovo(false)}
          aoSalvo={async (a) => {
            notificar("Abastecimento lançado.");
            if (a.alerta) setAviso(`${a.placa}: ${a.kml?.toLocaleString("pt-BR")} km/l ${a.alerta === "ALTO" ? "(consumo acima do normal do veículo)" : "(muito melhor que a média: confira km e litros)"}.`);
            await Promise.all([dados.recarregar(), veiculos.recarregar()]);
          }}
        />
      )}
    </div>
  );
}

/** Editar um abastecimento já lançado, com "Pago" sim/não (dono, 03/12/2026). Com conta no Financeiro, o pago é a baixa de lá. */
function FormEditarAbastecimento({ a, veiculos, aoFechar, aoSalvo }: { a: Abastecimento; veiculos: VeiculoChecklist[]; aoFechar: () => void; aoSalvo: () => Promise<void> }) {
  const num = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 2, useGrouping: false });
  const [veiculoId, setVeiculoId] = useState(a.veiculoId);
  const [data, setData] = useState(a.data);
  const [km, setKm] = useState(String(a.km));
  const [litros, setLitros] = useState(num(a.litros));
  const [valor, setValor] = useState((a.valorCentavos / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 }));
  const [posto, setPosto] = useState(a.posto ?? "");
  const [cheio, setCheio] = useState(a.tanqueCheio);
  const [tipo, setTipo] = useState<TipoAbastecimento>(a.tipo ?? "COMBUSTIVEL");
  const [pago, setPago] = useState(!!a.pago);
  const temConta = !!a.lancamentoId;
  const contaPaga = a.pagamento?.situacao === "REALIZADO";
  const combustivel = tipo === "COMBUSTIVEL";
  async function enviar() {
    const k = numeroDeTexto(km);
    const l = numeroDeTexto(litros, true);
    const v = centavosDeTexto(valor);
    if (k == null || Number.isNaN(k)) throw new Error("Informe o km do hodômetro.");
    if (l == null || Number.isNaN(l) || l <= 0) throw new Error("Informe os litros (ex.: 45,5).");
    if (v == null || Number.isNaN(v)) throw new Error("Informe o valor total em reais (ex.: 1.234,56).");
    await api.put(`/api/frota/abastecimentos/${a.id}`, {
      veiculoId, data, km: k, litros: l, ...(contaPaga ? {} : { valorCentavos: v }), posto: posto.trim() || null, tanqueCheio: combustivel ? cheio : false, tipo,
      ...(temConta ? {} : { pago }),
    });
    await aoSalvo();
  }
  return (
    <FormModal titulo={`Editar abastecimento · ${a.placa}`} aoFechar={aoFechar} aoEnviar={enviar}>
      <div className="grade-campos">
        <div className="campo">
          <label htmlFor="fe-tipo">Serviço</label>
          <select id="fe-tipo" value={tipo} onChange={(e) => setTipo(e.target.value as TipoAbastecimento)}>
            {TIPOS_ABASTECIMENTO.map((t) => <option key={t} value={t}>{ROTULO_TIPO_ABASTECIMENTO[t]}</option>)}
          </select>
        </div>
        <div className="campo"><label htmlFor="fe-veiculo">Veículo</label><SeletorVeiculo id="fe-veiculo" valor={veiculoId} aoMudar={setVeiculoId} veiculos={veiculos} /></div>
        <div className="campo"><label htmlFor="fe-data">Data</label><input id="fe-data" type="date" value={data} onChange={(e) => setData(e.target.value)} /></div>
        <div className="campo"><label htmlFor="fe-km">Km do hodômetro</label><input id="fe-km" inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value)} /></div>
        <div className="campo"><label htmlFor="fe-litros">Litros</label><input id="fe-litros" inputMode="decimal" value={litros} onChange={(e) => setLitros(e.target.value)} /></div>
        <div className="campo">
          <label htmlFor="fe-valor">Valor total (R$)</label>
          <input id="fe-valor" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} disabled={contaPaga} />
          {contaPaga && <span className="campo__ajuda">A conta já foi paga no Financeiro: o valor não muda mais por aqui.</span>}
        </div>
        <div className="campo"><label htmlFor="fe-posto">Posto</label><input id="fe-posto" value={posto} maxLength={120} onChange={(e) => setPosto(e.target.value)} /></div>
        <div className="campo">
          <label htmlFor="fe-pago">Pago</label>
          <select id="fe-pago" value={pago ? "sim" : "nao"} onChange={(e) => setPago(e.target.value === "sim")} disabled={temConta}>
            <option value="nao">Não</option>
            <option value="sim">Sim</option>
          </select>
          {temConta && <span className="campo__ajuda">Tem conta a pagar no Financeiro: o pagamento é marcado lá, na baixa (com o comprovante).</span>}
        </div>
      </div>
      {combustivel && <label className="interruptor"><input type="checkbox" checked={cheio} onChange={(e) => setCheio(e.target.checked)} /> Completou o tanque (necessário para calcular km/l)</label>}
    </FormModal>
  );
}

/** Pagamento do abastecimento = a conta a pagar gerada no Financeiro (18/11/2026); sem conta, o "Pago" marcado na frota (03/12/2026). */
function SituacaoPagamento({ a }: { a: Abastecimento }) {
  if (!a.pagamento) {
    if (a.pago) return <span className="etiqueta etiqueta--sucesso">Pago</span>;
    return <span className="texto-fraco">{a.lancamentoId === undefined || !a.lancamentoId ? "Não pago · sem conta" : "—"}</span>;
  }
  if (a.pagamento.situacao === "REALIZADO") {
    return <>
      <span className="etiqueta etiqueta--sucesso">Pago em {formatarData(a.pagamento.pagoEm ?? a.pagamento.vencimento)}</span>
      {!a.pagamento.comprovante && <div><span className="etiqueta etiqueta--atencao">sem comprovante</span></div>}
    </>;
  }
  return <span className="etiqueta etiqueta--neutra">Em aberto · vence {formatarData(a.pagamento.vencimento)}</span>;
}
