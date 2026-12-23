import { exigirAdmin } from '@/lib/auth'
import Link from 'next/link'
import { config, motoristas, viagensDoMes, acertosDoMes, lancamentosDoMes, mesesDisponiveis } from '@/lib/dados'
import { acerto, calcViagem } from '@/lib/calc'
import { mesAtual, mesValido, nomeMes, dataDe } from '@/lib/datas'
import { dataLonga, primeiroNome, reaisC } from '@/lib/format'
import { Cabecalho, Periodo, Vazio } from '../ui'
import { desfazerPago } from '../actions'
import { Editor } from './editor'

export const metadata = { title: 'Comissões e adiantamentos' }

export default async function Comissoes(props: PageProps<'/admin/comissoes'>) {
  await exigirAdmin() // o layout não roda de novo ao trocar de aba
  const sp = await props.searchParams
  const atual = mesAtual()
  const mes = mesValido(sp.mes) && sp.mes <= atual ? sp.mes : atual
  const [cfg, ms, vs, pagos, lancs, meses] = await Promise.all([config(), motoristas(), viagensDoMes(mes), acertosDoMes(mes), lancamentosDoMes(mes), mesesDisponiveis(atual)])
  const linhas = ms.map((m) => {
    const minhas = vs.filter((v) => v.motoristaId === m.id), ls = lancs.filter((l) => l.motoristaId === m.id)
    return { m, minhas, ls, a: acerto(minhas, cfg.retornoPct, ls), pago: pagos.find((p) => p.motoristaId === m.id) }
  }).filter((l) => l.m.ativo || l.minhas.length || l.ls.length)
  const sel = linhas.find((l) => l.m.id === Number(sp.motorista)) ?? linhas.find((l) => l.minhas.length) ?? linhas[0]
  const url = (id: number) => `/admin/comissoes?mes=${mes}&motorista=${id}`

  return (
    <>
      <Cabecalho titulo="Comissões e adiantamentos" texto="Mude a comissão e o adiantamento de cada viagem e lance valores a mais ou a menos. O saldo recalcula enquanto você digita e só vale depois de salvar.">
        <Periodo meses={meses} mes={mes} base="/admin/comissoes" extra={sel ? `motorista=${sel.m.id}` : ''} />
      </Cabecalho>
      {!sel ? <Vazio>Cadastre um motorista para começar.</Vazio> : (
        <>
          <nav className="seg" aria-label="Motorista" style={{ alignSelf: 'flex-start' }}>
            {linhas.map((l) => (
              <Link key={l.m.id} href={url(l.m.id)} aria-current={l === sel ? 'page' : undefined} title={l.m.nome}>
                {linhas.filter((x) => primeiroNome(x.m.nome) === primeiroNome(l.m.nome)).length > 1 ? l.m.nome : primeiroNome(l.m.nome)}{l.pago ? ' ✓' : ''}
              </Link>
            ))}
          </nav>
          {sel.pago && (
            <form action={desfazerPago.bind(null, sel.m.id, mes, url(sel.m.id))} className="aviso ok row between">
              <span>Acerto de {nomeMes(mes).toLowerCase()} pago em {dataLonga(dataDe(sel.pago.pagoEm))}: {reaisC(sel.pago.valor)}. Os valores estão travados.</span>
              <button className="btn sm">Reabrir para editar</button>
            </form>
          )}
          <Editor
            // A chave muda quando os dados do servidor mudam (depois de salvar), e o editor recomeça a partir deles.
            key={JSON.stringify([sel.m.id, mes, !!sel.pago, sel.minhas.map((v) => [v.id, v.frete, v.comissaoPct, v.comissaoValor, v.adiantamento, v.status]), sel.ls.map((l) => [l.id, l.tipo, l.descricao, l.valor]), sel.a.reembolso])}
            motoristaId={sel.m.id} nome={sel.m.nome} mes={mes} nomeMes={nomeMes(mes).toLowerCase()} travado={!!sel.pago} reembolso={sel.a.reembolso}
            viagens={sel.minhas.map((v) => ({
              id: v.id, rota: `${v.origem} → ${v.destino}`, inicio: v.inicio, fim: v.fim, encerrada: v.status === 'encerrada', frete: v.frete,
              comissaoPct: v.comissaoPct, comissaoValor: v.comissaoValor, adiantamento: v.adiantamento, reembolso: calcViagem(v, cfg.retornoPct).reembolso,
            }))}
            lancamentos={sel.ls.map((l) => ({ id: l.id, tipo: l.tipo, descricao: l.descricao, valor: l.valor }))}
          />
        </>
      )}
    </>
  )
}
