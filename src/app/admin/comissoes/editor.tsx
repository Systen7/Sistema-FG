'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { Calculator, Download, Minus, Plus, RotateCcw, Save, Trash2 } from 'lucide-react'
import { toast } from '@/components/toast'
import { resolverConta, textoValor } from '@/lib/conta'
import { comissaoDe } from '@/lib/calc'
import { dataCurta, lerNumero, num, reaisC } from '@/lib/format'
import { salvarComissoes } from './actions'

type Tipo = 'adiantamento' | 'desconto' | 'acrescimo'
type V = { id: number; rota: string; inicio: string; fim: string | null; encerrada: boolean; frete: number; comissaoPct: number; comissaoValor: number | null; adiantamento: number; reembolso: number }
type L = { id: number | null; tipo: Tipo; descricao: string; valor: number | null }
type LinhaL = L & { k: string }
// null = campo com conta incompleta ou inválida: trava o Salvar até corrigir.
type LinhaV = { pct: number | null; valor: number | null; adiantamento: number | null; manual: boolean }

const TIPOS: Record<Tipo, { nome: string; sinal: 1 | -1; exemplo: string }> = {
  adiantamento: { nome: 'Adiantamento avulso', sinal: -1, exemplo: 'Ex.: vale de sexta-feira' },
  desconto: { nome: 'Desconto', sinal: -1, exemplo: 'Ex.: multa, avaria' },
  acrescimo: { nome: 'Acréscimo', sinal: 1, exemplo: 'Ex.: prêmio, diária' },
}
const inicial = (v: V): LinhaV => ({ pct: v.comissaoPct, valor: comissaoDe(v), adiantamento: v.adiantamento, manual: v.comissaoValor != null })
const pctTexto = (p: number) => String(p).replace('.', ',')

export function Editor({ motoristaId, nome, mes, nomeMes, travado, reembolso, viagens, lancamentos }: {
  motoristaId: number; nome: string; mes: string; nomeMes: string; travado: boolean; reembolso: number; viagens: V[]; lancamentos: (L & { id: number; valor: number })[]
}) {
  const router = useRouter()
  const [linhas, setLinhas] = useState<Record<number, LinhaV>>(() => Object.fromEntries(viagens.map((v) => [v.id, inicial(v)])))
  const [ls, setLs] = useState<LinhaL[]>(() => lancamentos.map((l) => ({ ...l, k: String(l.id) })))
  const [versao, setVersao] = useState(0) // muda ao desfazer, para os campos relerem o valor
  const [erro, setErro] = useState('')
  const [pend, start] = useTransition()
  const seq = useRef(0)

  const mudadas = viagens.filter((v) => {
    const l = linhas[v.id], o = inicial(v)
    return l.pct !== o.pct || l.valor !== o.valor || l.adiantamento !== o.adiantamento || l.manual !== o.manual
  })
  const lsMudados = ls.filter((l) => { const o = lancamentos.find((x) => x.id === l.id); return !o || o.tipo !== l.tipo || o.descricao !== l.descricao || o.valor !== l.valor })
  const removidos = lancamentos.filter((o) => !ls.some((l) => l.id === o.id))
  const sujo = mudadas.length + lsMudados.length + removidos.length > 0
  const invalido = mudadas.some((v) => { const l = linhas[v.id]; return l.pct == null || l.valor == null || l.adiantamento == null })
    || lsMudados.some((l) => !l.valor || !l.descricao.trim())

  const enc = viagens.filter((v) => v.encerrada)
  const somaL = (t: Tipo) => ls.filter((l) => l.tipo === t).reduce((s, l) => s + (l.valor ?? 0), 0)
  const comissoes = enc.reduce((s, v) => s + (linhas[v.id].valor ?? 0), 0)
  const adiantamentos = enc.reduce((s, v) => s + (linhas[v.id].adiantamento ?? 0), 0) + somaL('adiantamento')
  const saldo = comissoes + reembolso + somaL('acrescimo') - adiantamentos - somaL('desconto')
  const saldoAntes = enc.reduce((s, v) => s + comissaoDe(v) - v.adiantamento, 0) + reembolso + lancamentos.reduce((s, l) => s + TIPOS[l.tipo].sinal * l.valor, 0)

  useEffect(() => {
    if (!sujo) return
    const h = (e: BeforeUnloadEvent) => e.preventDefault()
    // Trocar de motorista ou de aba também perderia o que não foi salvo.
    const c = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest('a[href]')
      if (a && a.getAttribute('target') !== '_blank' && !confirm('Há alterações que não foram salvas. Sair mesmo assim?')) { e.preventDefault(); e.stopPropagation() }
    }
    window.addEventListener('beforeunload', h)
    document.addEventListener('click', c, true)
    return () => { window.removeEventListener('beforeunload', h); document.removeEventListener('click', c, true) }
  }, [sujo])

  const mudar = (id: number, p: Partial<LinhaV>) => { setErro(''); setLinhas((x) => ({ ...x, [id]: { ...x[id], ...p } })) }
  const mudarPct = (v: V, pct: number | null) => mudar(v.id, { pct, manual: false, valor: pct == null ? null : comissaoDe({ frete: v.frete, comissaoPct: pct, comissaoValor: null }) })
  const mudarL = (k: string, p: Partial<L>) => { setErro(''); setLs((x) => x.map((l) => (l.k === k ? { ...l, ...p } : l))) }
  const adicionar = (tipo: Tipo) => setLs((x) => [...x, { k: 'novo' + ++seq.current, id: null, tipo, descricao: '', valor: null }])
  const desfazer = () => {
    setLinhas(Object.fromEntries(viagens.map((v) => [v.id, inicial(v)]))); setLs(lancamentos.map((l) => ({ ...l, k: String(l.id) }))); setErro(''); setVersao((n) => n + 1)
  }
  const salvar = () => {
    if (invalido) return setErro('Complete os campos marcados: toda conta precisa estar certa, e todo lançamento precisa de descrição e valor.')
    start(async () => {
      const r = await salvarComissoes(motoristaId, mes, {
        viagens: mudadas.map((v) => {
          const l = linhas[v.id]
          return { id: v.id, comissaoPct: l.pct!, comissaoValor: l.manual ? l.valor! : null, adiantamento: l.adiantamento!, antes: { comissaoPct: v.comissaoPct, comissaoValor: v.comissaoValor, adiantamento: v.adiantamento } }
        }),
        lancamentos: lsMudados.map((l) => ({ id: l.id, tipo: l.tipo, descricao: l.descricao, valor: l.valor!, antes: lancamentos.find((o) => o.id === l.id) ?? null })), removidos,
      })
      if (r.erro) return setErro(r.erro)
      toast('Comissões e adiantamentos salvos')
      router.refresh()
    })
  }

  return (
    <>
      <section className="hero">
        <div className="row pdfs">
          {/* O PDF sai com o que está salvo; com mudança pendente, sairia diferente da tela. */}
          {sujo ? <span className="small warnc">Salve para baixar o PDF</span> : <>
            <a className="btn sm" href={`/api/admin/exportar?tipo=comissoes&mes=${mes}&motorista=${motoristaId}`} download><Download className="ico" />Baixar PDF</a>
            <a className="btn sm" href={`/api/admin/exportar?tipo=comissoes&mes=${mes}`} download><Download className="ico" />PDF de todos</a>
          </>}
        </div>
        <div>
          <span className="lbl">{saldo < 0 ? 'Motorista devolve' : 'Saldo a pagar'} · {nome} · {nomeMes}</span>
          <b className={'big' + (saldo < 0 ? ' negv' : '')} style={{ fontSize: 'clamp(38px, 6vw, 64px)' }} aria-live="polite" data-testid="saldo">{reaisC(Math.abs(saldo))}</b>
          <span className="muted">{saldo !== saldoAntes ? <>Antes: {reaisC(saldoAntes)} · diferença de <b className={saldo > saldoAntes ? 'pos' : 'neg'}>{saldo > saldoAntes ? '+' : ''}{reaisC(saldo - saldoAntes)}</b></> : 'Comissões + reembolsos + acréscimos − adiantamentos − descontos'}</span>
        </div>
        <div className="minis">
          <div><span className="lbl">Comissões</span><b>{reaisC(comissoes)}</b></div>
          <div><span className="lbl">Reembolsos</span><b>{reaisC(reembolso)}</b></div>
          <div><span className="lbl">Acréscimos</span><b>{reaisC(somaL('acrescimo'))}</b></div>
          <div><span className="lbl">Adiantamentos</span><b>{reaisC(-adiantamentos)}</b></div>
          <div><span className="lbl">Descontos</span><b>{reaisC(-somaL('desconto'))}</b></div>
        </div>
      </section>

      {!travado && <p className="aviso info"><Calculator className="ico" /><span>Os campos de valor fazem conta: digite <b>1500+200-50</b> ou <b>1000-10%</b> e aperte Enter. Os botões − e + continuam a conta a partir do valor atual.</span></p>}

      <section className="panel">
        <header><h2>Viagens</h2><span className="small muted">{viagens.length} em {nomeMes}</span></header>
        {!viagens.length ? <p className="muted">Nenhuma viagem começou neste mês. Você ainda pode lançar valores avulsos abaixo.</p> : (
          <div className="scroll"><table className="blocos">
            <thead><tr><th>Viagem</th><th className="r">Frete</th><th>Comissão %</th><th>Comissão (R$)</th><th>Adiantamento (R$)</th><th className="r">Fica</th></tr></thead>
            <tbody>
              {viagens.map((v) => {
                const l = linhas[v.id]
                return (
                  <tr key={v.id} data-testid={`viagem-${v.id}`}>
                    <td className="wrap"><Link href={`/admin/viagens/${v.id}`} style={{ color: 'inherit' }}>{v.rota}</Link><br />
                      <span className="small muted">nº {v.id} · {dataCurta(v.inicio)}{v.fim ? ` a ${dataCurta(v.fim)}` : ''}</span> {!v.encerrada && <span className="chip run" title="Entra no saldo quando a viagem for encerrada">em viagem, fora do saldo</span>}</td>
                    <td className="r" data-t="Frete">{v.frete ? reaisC(v.frete) : <span className="chip warn">a confirmar</span>}</td>
                    <td data-t="Comissão %"><CampoPct key={versao} valor={l.pct} travado={travado} rotulo={`Comissão da viagem ${v.id} em %`} onChange={(p) => mudarPct(v, p)} /></td>
                    <td data-t="Comissão (R$)">
                      <CampoConta key={versao} valor={l.valor} travado={travado} rotulo={`Comissão da viagem ${v.id} em reais`} onChange={(c) => mudar(v.id, { valor: c, manual: true })} />
                      {l.manual && <span className="row small" style={{ gap: 6, marginTop: 4 }}><span className="chip warn">valor fixo</span>{!travado && <button type="button" className="linkbtn" onClick={() => mudarPct(v, l.pct ?? v.comissaoPct)}>voltar para {num(l.pct ?? v.comissaoPct, (l.pct ?? v.comissaoPct) % 1 ? 2 : 0)}%</button>}</span>}
                    </td>
                    <td data-t="Adiantamento (R$)"><CampoConta key={versao} valor={l.adiantamento} travado={travado} rotulo={`Adiantamento da viagem ${v.id}`} onChange={(c) => mudar(v.id, { adiantamento: c })} /></td>
                    <td className="r" data-t="Fica para o motorista"><b>{reaisC((l.valor ?? 0) + v.reembolso - (l.adiantamento ?? 0))}</b>{v.reembolso > 0 && <><br /><span className="small muted">com {reaisC(v.reembolso)} de reembolso</span></>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="panel">
        <header><h2>Valores avulsos do mês</h2>
          {!travado && <span className="row">
            <button type="button" className="btn sm" onClick={() => adicionar('adiantamento')}><Minus className="ico" />Adiantamento</button>
            <button type="button" className="btn sm" onClick={() => adicionar('desconto')}><Minus className="ico" />Desconto</button>
            <button type="button" className="btn sm" onClick={() => adicionar('acrescimo')}><Plus className="ico" />Acréscimo</button>
          </span>}
        </header>
        {!ls.length ? <p className="muted">Nada lançado. Use para valores que não são de uma viagem, como um vale, uma multa ou um prêmio.</p> : (
          <div className="list">
            {ls.map((l) => (
              <div key={l.k} className="lanc">
                <select className="inp" value={l.tipo} disabled={travado} aria-label="Tipo do lançamento" onChange={(e) => mudarL(l.k, { tipo: e.target.value as Tipo })}>
                  {Object.entries(TIPOS).map(([k, t]) => <option key={k} value={k}>{t.sinal > 0 ? '+' : '−'} {t.nome}</option>)}
                </select>
                <input className="inp" value={l.descricao} disabled={travado} maxLength={120} placeholder={TIPOS[l.tipo].exemplo} aria-label="Descrição do lançamento" onChange={(e) => mudarL(l.k, { descricao: e.target.value })} />
                <CampoConta key={versao} valor={l.valor} travado={travado} rotulo="Valor do lançamento" onChange={(c) => mudarL(l.k, { valor: c })} />
                {!travado && <button type="button" className="btn sm ghost del" aria-label={`Apagar lançamento ${l.descricao}`} onClick={() => setLs((x) => x.filter((y) => y.k !== l.k))}><Trash2 className="ico" /></button>}
              </div>
            ))}
          </div>
        )}
        <p className="small muted">Acréscimos e descontos mudam só o acerto. Para o valor entrar também no lucro da viagem, altere a comissão dela.</p>
      </section>

      {erro && <p className="aviso bad" role="alert">{erro}</p>}
      {!travado && (
        <div className={'salvar row between' + (sujo ? ' sujo' : '')}>
          <span className={sujo ? 'warnc' : 'muted'}>{sujo ? 'Alterações ainda não salvas' : 'Tudo salvo'}</span>
          <span className="row">
            <Link href={`/admin/acerto?mes=${mes}`} className="btn ghost">Ver acerto</Link>
            <button type="button" className="btn" disabled={!sujo || pend} onClick={desfazer}><RotateCcw className="ico" />Desfazer</button>
            <button type="button" className="btn pri" disabled={!sujo || pend} onClick={salvar}>{pend ? <span className="spin" /> : <Save className="ico" />}Salvar</button>
          </span>
        </div>
      )}
    </>
  )
}

/** Campo de dinheiro que faz conta. Mostra o resultado enquanto digita e fixa ao sair do campo ou com Enter. */
function CampoConta({ valor, onChange, rotulo, travado }: { valor: number | null; onChange: (c: number | null) => void; rotulo: string; travado: boolean }) {
  const [txt, setTxt] = useState<string | null>(null) // null = fora de edição, mostra o valor
  const ref = useRef<HTMLInputElement>(null)
  const mostra = txt ?? (valor == null ? '' : textoValor(valor))
  const r = txt == null ? valor : resolverConta(txt)
  const ruim = txt != null && txt.trim() !== '' && (r == null || r < 0)
  const conta = txt != null && /[+\-−*/×÷x%()]/i.test(txt)
  const digitar = (t: string) => { setTxt(t); const v = resolverConta(t); onChange(v == null || v < 0 ? null : v) }
  const fixar = () => { if (txt != null && !ruim && txt.trim()) setTxt(null) }
  const operar = (op: string) => {
    const base = mostra.trim().replace(/[+\-−*/]$/, '')
    digitar((base || '0') + op)
    const i = ref.current
    if (i) { i.focus(); requestAnimationFrame(() => i.setSelectionRange(i.value.length, i.value.length)) }
  }
  return (
    <span className="conta">
      <span className="conta-l">
        {!travado && <button type="button" aria-label={`Diminuir: ${rotulo}`} onMouseDown={(e) => e.preventDefault()} onClick={() => operar('-')}><Minus className="ico" /></button>}
        <input ref={ref} className="inp" inputMode="decimal" autoComplete="off" placeholder="0,00" aria-label={rotulo} aria-invalid={ruim || (txt != null && !txt.trim()) || undefined} disabled={travado} value={mostra}
          onFocus={(e) => { if (txt == null) e.target.select() }} onChange={(e) => digitar(e.target.value)} onBlur={fixar}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); fixar() } }} />
        {!travado && <button type="button" aria-label={`Somar: ${rotulo}`} onMouseDown={(e) => e.preventDefault()} onClick={() => operar('+')}><Plus className="ico" /></button>}
      </span>
      {conta && <span className={'small ' + (ruim ? 'neg' : 'pos')}>{r == null ? 'continue a conta…' : r < 0 ? 'não pode ficar negativo' : '= ' + reaisC(r)}</span>}
    </span>
  )
}

function CampoPct({ valor, onChange, rotulo, travado }: { valor: number | null; onChange: (p: number | null) => void; rotulo: string; travado: boolean }) {
  const [txt, setTxt] = useState<string | null>(null)
  return (
    <input className="inp" style={{ width: 84 }} inputMode="decimal" autoComplete="off" aria-label={rotulo} aria-invalid={valor == null || undefined} disabled={travado}
      value={txt ?? (valor == null ? '' : pctTexto(valor))} onFocus={(e) => e.target.select()} onBlur={() => { if (valor != null) setTxt(null) }}
      onChange={(e) => {
        setTxt(e.target.value)
        const p = /^\d{1,3}([.,]\d*)?$/.test(e.target.value.trim()) ? lerNumero(e.target.value.trim().replace('.', ',')) : null
        onChange(p == null || p > 100 ? null : Math.round(p * 100) / 100)
      }} />
  )
}
