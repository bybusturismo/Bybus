import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { MelhoresHorarios } from "@bybus/core";
import "../../estilos/visao-geral.css";
import { api, mensagemDeErro } from "../../api/cliente";
import { Aviso, Carregando, ErroCarga, Vazio } from "../../componentes/Estados";
import { Icone } from "../../componentes/Icone";
import { CabecalhoPagina, FaixaNumeros } from "../../componentes/Pagina";
import { useNotificar } from "../../componentes/Notificacoes";
import { useSessao } from "../../sessao/Sessao";
import { formatarDataHora, formatarNumero } from "../../util/formato";
import { useCarregar } from "../../util/useCarregar";
import { FiltroPeriodo, usePeriodo } from "./comum";
import { LinhaDiaria, MelhoresHorariosBloco } from "./Instagram";

export interface EstadoMeta {
  app: { appId: string; nome: string | null } | null;
  retorno: string | null;
  conectado: { pagina: string; instagram: string | null; instagramLigado: boolean; conectadoEm: string } | null;
  instagramPeloServidor: boolean;
  escolher: Array<{ id: string; nome: string; instagram: string | null }> | null;
}
export interface PainelFacebook {
  modo: { conectado: boolean; real: boolean; pagina: string | null };
  periodo: { de: string; ate: string };
  atualizadoEm: string | null;
  resumo: { seguidores: number | null; variacaoSeguidores: number | null; alcance: number; posts: number; engajamento: number };
  serie: Array<{ data: string; seguidores: number | null; alcance: number | null }>;
  ranking: Array<{ id: string; texto: string | null; link: string | null; publicadoEm: string | null; reacoes: number | null; comentarios: number | null; compartilhamentos: number | null; engajamento: number }>;
  melhores: MelhoresHorarios;
}

const MENSAGEM_RETORNO: Record<string, { tipo: "sucesso" | "info" | "erro"; texto: string }> = {
  conectado: { tipo: "sucesso", texto: "Facebook conectado. Clique em “Atualizar agora” para ler os primeiros números." },
  escolher: { tipo: "info", texto: "Você administra mais de uma Página: escolha abaixo qual é a da By Bus." },
  cancelado: { tipo: "info", texto: "A conexão foi cancelada no Facebook. Nada mudou." },
};
const ERROS_RETORNO: Record<string, string> = {
  META_ESTADO_INVALIDO: "A autorização demorou mais de 10 minutos ou já foi usada. Clique em “Conectar com Facebook” de novo.",
  META_RECUSOU: "O Facebook não devolveu a autorização. Confira se o endereço de retorno está cadastrado no app da Meta e tente de novo.",
  META_SEM_PAGINA: "Esse Facebook não administra nenhuma Página, ou a Página da By Bus não foi marcada na autorização. Tente de novo e marque a Página.",
  META_SEM_APP: "Falta o passo 1 (ID do app e chave secreta).",
};

/** Ligar a Meta pela tela: passo 1 (ID do app e chave secreta) e passo 2 ("Conectar com Facebook"). Só quem gerencia o Marketing. */
function ConexaoMeta({ estado, aoMudar }: { estado: EstadoMeta; aoMudar: () => Promise<void> }) {
  const notificar = useNotificar();
  const [appId, setAppId] = useState(estado.app?.appId ?? "");
  const [segredo, setSegredo] = useState("");
  const [trocarApp, setTrocarApp] = useState(!estado.app);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function executar(f: () => Promise<void>) {
    setErro(null); setOcupado(true);
    try { await f(); } catch (x) { setErro(mensagemDeErro(x)); } finally { setOcupado(false); }
  }
  const salvarApp = () => executar(async () => {
    const r = await api.put<{ appId: string; nome: string | null }>("/api/marketing/meta/app", { appId, segredo });
    setSegredo(""); setTrocarApp(false);
    notificar(`App da Meta conferido${r.nome ? ` (${r.nome})` : ""}.`);
    await aoMudar();
  });
  const conectar = () => executar(async () => { const { url } = await api.get<{ url: string }>("/api/marketing/meta/conectar"); window.location.assign(url); });
  const escolher = (paginaId: string) => executar(async () => { await api.post("/api/marketing/meta/pagina", { paginaId }); notificar("Página conectada."); await aoMudar(); });
  const desconectar = () => executar(async () => {
    if (!window.confirm("Desconectar o Facebook e o Instagram? Os números já lidos continuam aqui.")) return;
    await api.delete("/api/marketing/meta/conexao");
    await aoMudar();
  });

  const c = estado.conectado;
  return (
    <details className="cartao" open={!c}>
      <summary><Icone nome="engrenagem" /> {c ? `Conectado: ${c.pagina}${c.instagram ? ` e @${c.instagram}` : ""}` : "Conectar Facebook e Instagram"}</summary>
      {erro && <Aviso tipo="erro">{erro}</Aviso>}
      {c ? (
        <div className="mkt-passos">
          <p>
            Página do Facebook: <strong>{c.pagina}</strong>.{" "}
            {c.instagramLigado ? <>Instagram: <strong>@{c.instagram}</strong>.</> : <>Nenhum Instagram profissional ligado a essa Página (ligue no app do Instagram: Configurações → Conta → Compartilhar com o Facebook, e conecte de novo).</>}
            {estado.instagramPeloServidor && <> O Instagram está sendo lido pela chave guardada no servidor.</>}
          </p>
          <p className="texto-fraco">Conectado em {formatarDataHora(c.conectadoEm)}.</p>
          <div className="barra-acoes">
            <button type="button" className="botao botao--secundario botao--pequeno" disabled={ocupado} onClick={() => void conectar()}><Icone nome="desfazer" /> Conectar de novo</button>
            <button type="button" className="botao botao--perigo botao--pequeno" disabled={ocupado} onClick={() => void desconectar()}><Icone nome="x" /> Desconectar</button>
          </div>
        </div>
      ) : (
        <ol className="mkt-passos">
          <li>
            <strong>App da Meta</strong> (uma vez só).{" "}
            {estado.app && !trocarApp ? (
              <>Conferido: {estado.app.nome ?? "app"} (ID {estado.app.appId}). <button type="button" className="botao botao--link" onClick={() => setTrocarApp(true)}>Trocar</button></>
            ) : (
              <>
                <span className="texto-fraco"> Em developers.facebook.com, abra o app da By Bus → Configurações do app → Básico, e copie os dois campos abaixo.</span>
                {estado.retorno ? (
                  <div className="texto-fraco">No mesmo app, em Login do Facebook → Configurações, cole este endereço em “URIs de redirecionamento do OAuth válidos”: <code>{estado.retorno}</code></div>
                ) : <Aviso tipo="atencao">O endereço público do sistema não está configurado no servidor; sem ele o Facebook não consegue voltar para cá.</Aviso>}
                <form className="barra-acoes" onSubmit={(e) => { e.preventDefault(); void salvarApp(); }}>
                  <div className="campo">
                    <label htmlFor="meta-app-id">ID do app</label>
                    <input id="meta-app-id" inputMode="numeric" autoComplete="off" value={appId} onChange={(e) => setAppId(e.target.value)} required />
                  </div>
                  <div className="campo">
                    <label htmlFor="meta-segredo">Chave secreta do app</label>
                    <input id="meta-segredo" type="password" autoComplete="off" value={segredo} onChange={(e) => setSegredo(e.target.value)} required />
                  </div>
                  <button type="submit" className="botao botao--secundario" disabled={ocupado || !appId.trim() || !segredo.trim()}><Icone nome="check" /> Salvar e conferir</button>
                </form>
                <p className="texto-fraco">A chave secreta fica guardada cifrada e não volta para a tela.</p>
              </>
            )}
          </li>
          <li>
            <strong>Autorizar.</strong>{" "}
            {estado.escolher ? (
              <>
                Escolha a Página da By Bus:
                <ul>
                  {estado.escolher.map((p) => (
                    <li key={p.id}>
                      <button type="button" className="botao botao--link" disabled={ocupado} onClick={() => void escolher(p.id)}>{p.nome}</button>
                      {p.instagram ? <span className="texto-fraco"> (Instagram @{p.instagram})</span> : <span className="texto-fraco"> (sem Instagram ligado)</span>}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <span className="texto-fraco">Entre com o Facebook que administra a Página da By Bus e marque a Página (e o Instagram) quando o Facebook perguntar.</span>{" "}
                <button type="button" className="botao botao--primario botao--pequeno" disabled={ocupado || !estado.app || !estado.retorno} onClick={() => void conectar()}><Icone nome="conexao" /> Conectar com Facebook</button>
              </>
            )}
          </li>
        </ol>
      )}
    </details>
  );
}

export function Facebook() {
  const { pode } = useSessao();
  const gerente = pode("marketing:gerenciar");
  const notificar = useNotificar();
  const [busca, setBusca] = useSearchParams();
  const [periodo, setPeriodo] = usePeriodo(30, 0);
  const [atualizando, setAtualizando] = useState(false);
  const painel = useCarregar((s) => api.get<PainelFacebook>(`/api/marketing/facebook?de=${periodo.de}&ate=${periodo.ate}`, s), [periodo.de, periodo.ate]);
  const estado = useCarregar((s) => (gerente ? api.get<EstadoMeta>("/api/marketing/meta/conexao", s) : Promise.resolve(null)), [gerente]);
  const p = painel.dados;
  const retorno = busca.get("meta");
  const codigo = busca.get("codigo");
  useEffect(() => { if (retorno) { const t = setTimeout(() => setBusca({}, { replace: true }), 20_000); return () => clearTimeout(t); } }, [retorno, setBusca]);

  async function recarregarTudo() { await Promise.all([estado.recarregar(), painel.recarregar()]); }
  async function atualizar() {
    setAtualizando(true);
    try {
      const r = await api.post<{ facebook: { executou: boolean; motivo?: string; falhas: string[] }; instagram: { executou: boolean; falhas: string[] } }>("/api/marketing/facebook/atualizar");
      const falhas = r.facebook.falhas.length + r.instagram.falhas.length;
      if (!r.facebook.executou) notificar(r.facebook.motivo === "DESCONECTADO" ? "Facebook não conectado." : "Fora da produção a leitura fica desligada (modo simulado).");
      else notificar(falhas ? `Atualizado, com ${falhas} parte(s) que a Meta não devolveu.` : "Facebook e Instagram atualizados.", falhas ? "erro" : "sucesso");
      await painel.recarregar();
    } catch (e) { notificar(mensagemDeErro(e), "erro"); } finally { setAtualizando(false); }
  }

  const aviso = retorno === "erro" ? { tipo: "erro" as const, texto: ERROS_RETORNO[codigo ?? ""] ?? "Não foi possível conectar. Tente de novo." } : retorno ? MENSAGEM_RETORNO[retorno] : undefined;

  return (
    <div className="pagina">
      <CabecalhoPagina
        titulo="Facebook"
        descricao="Seguidores da Página, posts que mais engajam e melhores momentos para postar. É aqui que se conecta o Facebook e o Instagram."
        filtros={<FiltroPeriodo periodo={periodo} aoMudar={setPeriodo} />}
        acoes={gerente && p?.modo.conectado && <button type="button" className="botao botao--secundario" onClick={() => void atualizar()} disabled={atualizando}><Icone nome="desfazer" /> {atualizando ? "Atualizando…" : "Atualizar agora"}</button>}
      />
      {aviso && <Aviso tipo={aviso.tipo}>{aviso.texto}</Aviso>}
      {gerente && (estado.erro ? <ErroCarga mensagem={estado.erro} tentarDeNovo={estado.recarregar} /> : estado.dados && <ConexaoMeta estado={estado.dados} aoMudar={recarregarTudo} />)}
      {painel.carregando && !p ? <Carregando /> : painel.erro && !p ? <ErroCarga mensagem={painel.erro} tentarDeNovo={painel.recarregar} /> : p ? (
        <>
          {!p.modo.conectado && !gerente && <Aviso tipo="info" titulo="Facebook não conectado">Os números aparecem aqui depois que alguém que gerencia o Marketing conectar a Página.</Aviso>}
          {p.modo.conectado && !p.modo.real && <Aviso tipo="atencao" titulo="Modo simulado">Fora da produção o sistema não lê o Facebook.</Aviso>}
          {p.serie.length === 0 && p.ranking.length === 0 ? (
            <Vazio titulo="Ainda não há dados do Facebook neste período.">A leitura roda todo dia às 5h30 (ou use “Atualizar agora”).</Vazio>
          ) : (
            <>
              <FaixaNumeros rotulo="Números do período" itens={[
                { rotulo: "Seguidores", valor: p.resumo.seguidores === null ? "—" : formatarNumero(p.resumo.seguidores), detalhe: p.resumo.variacaoSeguidores === null ? undefined : `${p.resumo.variacaoSeguidores >= 0 ? "+" : ""}${formatarNumero(p.resumo.variacaoSeguidores)} no período` },
                { rotulo: "Alcance", valor: formatarNumero(p.resumo.alcance) },
                { rotulo: "Posts", valor: formatarNumero(p.resumo.posts), detalhe: `${formatarNumero(p.resumo.engajamento)} interações` },
              ]} />
              {p.atualizadoEm && <p className="texto-fraco">Última leitura: {formatarDataHora(p.atualizadoEm)}.</p>}
              <div className="secao-cartoes">
                <section className="cartao" aria-labelledby="fb-seg">
                  <h2 id="fb-seg">Evolução de seguidores</h2>
                  <LinhaDiaria titulo="Seguidores da Página por dia" descricao="Seguidores da Página do Facebook em cada dia do período." pontos={p.serie.map((d) => ({ data: d.data, valor: d.seguidores }))} classe="vg-c--SITE" rotuloSerie="Seguidores" ajustarEixo />
                </section>
                <section className="cartao" aria-labelledby="fb-alc">
                  <h2 id="fb-alc">Alcance diário</h2>
                  <LinhaDiaria titulo="Alcance da Página por dia" descricao="Pessoas alcançadas pela Página em cada dia do período." pontos={p.serie.map((d) => ({ data: d.data, valor: d.alcance }))} classe="vg-c--VIATOR" rotuloSerie="Alcance" />
                </section>
              </div>
              <section className="cartao" aria-labelledby="fb-rank">
                <h2 id="fb-rank">Posts que mais engajaram</h2>
                {p.ranking.length === 0 ? <p className="vg-vazio">Nenhum post publicado no período.</p> : (
                  <div className="tabela-rolagem">
                    <table className="tabela tabela--compacta">
                      <thead><tr><th>#</th><th>Post</th><th className="num">Reações</th><th className="num">Coment.</th><th className="num">Compart.</th><th className="num">Engajamento</th></tr></thead>
                      <tbody>
                        {p.ranking.map((x, i) => (
                          <tr key={x.id}>
                            <td>{i + 1}</td>
                            <td>{x.link ? <a href={x.link} target="_blank" rel="noopener noreferrer">{x.texto ?? "(sem texto)"}</a> : (x.texto ?? "(sem texto)")}<br /><span className="texto-fraco">{x.publicadoEm ? formatarDataHora(x.publicadoEm) : ""}</span></td>
                            {[x.reacoes, x.comentarios, x.compartilhamentos].map((v, k) => <td key={k} className="num">{v === null ? "—" : formatarNumero(v)}</td>)}
                            <td className="num"><strong>{formatarNumero(x.engajamento)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              <section className="cartao" aria-labelledby="fb-hor">
                <h2 id="fb-hor">Melhores dias e horários</h2>
                <MelhoresHorariosBloco m={p.melhores} formula="reações + comentários + compartilhamentos" />
              </section>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
