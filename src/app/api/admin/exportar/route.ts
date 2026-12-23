import { asc } from 'drizzle-orm'
import { db, schema } from '@/db'
import { adminDaApi } from '@/lib/auth'
import { config, viagensFiltradas, motoristas, caminhoes, manutencoes, lancamentosDoMes, acertosDoMes } from '@/lib/dados'
import { acerto, calcViagem } from '@/lib/calc'
import { dataDe, mesAtual, mesValido, nomeMes } from '@/lib/datas'
import { dataCurta, dataLonga, nomeTipo, num, reaisC } from '@/lib/format'
import { gerarPdf, gerarPdfComissoes, type Coluna } from '@/lib/pdf'

const val = (c: number) => (c < 0 ? '-' : '') + num(Math.abs(c) / 100, 2) // o "R$" fica no título da coluna
const soma = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0)
const enviar = (pdf: ArrayBuffer, nome: string) => new Response(pdf, {
  headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="fg-${nome}.pdf"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
})
const AVULSO = { adiantamento: 'Adiantamento avulso', desconto: 'Desconto', acrescimo: 'Acréscimo' }
const SITUACAO = { pendente: 'Pendente', aprovada: 'Aprovada', recusada: 'Recusada' }
const SITUACAO_DOC = { autorizado: 'Autorizado', encerrado: 'Encerrado', cancelado: 'Cancelado', sem_protocolo: 'Sem protocolo' }

/** Relatórios do escritório, sempre em PDF. */
export async function GET(req: Request) {
  if (!(await adminDaApi())) return new Response('Não autorizado', { status: 401 })
  const p = new URL(req.url).searchParams
  const tipo = p.get('tipo') ?? 'viagens', mesP = p.get('mes')
  let mes = mesValido(mesP) ? mesP : null
  const [cfg, ms, cs] = await Promise.all([config(), motoristas(), caminhoes()])
  const nm = (id: number) => ms.find((m) => m.id === id)?.nome ?? ''
  const pl = (id: number) => cs.find((c) => c.id === id)?.placa ?? ''
  let titulo: string, colunas: Coluna[], linhas: string[][], total: string[] | undefined
  const filtros: string[] = []
  const geradoEm = new Date().toLocaleString('pt-BR', { timeZone: process.env.TZ_EMPRESA || 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })

  if (tipo === 'comissoes') {
    const m = mes ?? mesAtual(), motoristaId = Number(p.get('motorista')) || undefined
    const [vs, lancs, pagos] = await Promise.all([viagensFiltradas({ mes: m, motoristaId }, null), lancamentosDoMes(m), acertosDoMes(m)])
    const lista = ms.filter((mo) => !motoristaId || mo.id === motoristaId).map((mo) => {
      const minhas = vs.filter((v) => v.motoristaId === mo.id).map((v) => ({ v, c: calcViagem(v, cfg.retornoPct) })), ls = lancs.filter((l) => l.motoristaId === mo.id)
      return { mo, minhas, ls, a: acerto(minhas.map((x) => x.v), cfg.retornoPct, ls), pago: pagos.find((x) => x.motoristaId === mo.id) }
    }).filter((x) => motoristaId || x.minhas.length || x.ls.length)
    const nome = motoristaId ? '-' + nm(motoristaId).normalize('NFD').replace(/[^a-zA-Z ]/g, '').trim().replace(/ +/g, '-').toLowerCase() : ''
    return enviar(gerarPdfComissoes({
      mes: nomeMes(m), empresa: cfg.nomeEmpresa, geradoEm,
      motoristas: lista.map(({ mo, minhas, ls, a, pago }) => {
        const enc = minhas.filter((x) => x.v.status === 'encerrada'), fica = ({ v, c }: (typeof minhas)[number]) => c.comissao + c.reembolso - v.adiantamento
        return {
          nome: mo.nome, situacao: pago ? `pago em ${dataLonga(dataDe(pago.pagoEm))}${pago.valor !== a.saldo ? ` (foi pago R$ ${val(pago.valor)})` : ''}` : 'em aberto',
          viagens: minhas.map((x) => [
            `${x.v.id} - ${x.v.origem} > ${x.v.destino}${x.v.status === 'andamento' ? '\n(em viagem, fora do saldo)' : ''}`, `${dataLonga(x.v.inicio)}\n${x.v.fim ? dataLonga(x.v.fim) : 'em viagem'}`, x.v.frete ? val(x.v.frete) : 'a confirmar',
            val(x.c.comissao) + (x.v.comissaoValor == null ? `\n(${num(x.v.comissaoPct, x.v.comissaoPct % 1 ? 2 : 0)}%)` : '\n(valor fixo)'), val(x.c.reembolso), val(-x.v.adiantamento), val(fica(x)),
          ]),
          totalViagens: ['Total das encerradas', '', val(soma(enc, (x) => x.v.frete)), val(soma(enc, (x) => x.c.comissao)), val(soma(enc, (x) => x.c.reembolso)), val(-soma(enc, (x) => x.v.adiantamento)), val(soma(enc, fica))],
          avulsos: ls.map((l) => [AVULSO[l.tipo], l.descricao, (l.tipo === 'acrescimo' ? '+' : '') + val(l.tipo === 'acrescimo' ? l.valor : -l.valor)]),
          resumo: [['Comissões', val(a.comissao)], ['Reembolsos', val(a.reembolso)], ['Acréscimos', val(a.acrescimo)], ['Adiantamentos', val(-a.adiantamento)], ['Descontos', val(-a.desconto)]],
          saldo: [a.saldo < 0 ? 'Motorista devolve' : 'Saldo do motorista', 'R$ ' + val(Math.abs(a.saldo))],
        }
      }),
    }), `comissoes-${m}${nome}`)
  }

  if (tipo === 'viagens') {
    const st = p.get('status'), status = st === 'andamento' || st === 'encerrada' ? st : undefined
    const motoristaId = Number(p.get('motorista')) || undefined
    const vs = (await viagensFiltradas({ mes: mes ?? undefined, status, motoristaId }, null)).map((v) => ({ v, c: calcViagem(v, cfg.retornoPct) }))
    if (motoristaId) filtros.push(nm(motoristaId))
    if (status) filtros.push(status === 'andamento' ? 'só em viagem' : 'só encerradas')
    titulo = 'Viagens'
    colunas = [
      { titulo: 'Nº', larg: 10 }, { titulo: 'Motorista / caminhão', larg: 30 }, { titulo: 'Rota e carga' }, { titulo: 'Saída e chegada', larg: 20 }, { titulo: 'Km (vazio)', dir: true, larg: 17 }, { titulo: 'Km/l', dir: true, larg: 11 },
      { titulo: 'Frete (R$)', dir: true, larg: 22 }, { titulo: 'Combust. (R$)', dir: true, larg: 20 }, { titulo: 'Pedágio (R$)', dir: true, larg: 20 }, { titulo: 'Outras (R$)', dir: true, larg: 20 },
      { titulo: 'Comissão (R$)', dir: true, larg: 20 }, { titulo: 'Adiant. (R$)', dir: true, larg: 19 }, { titulo: 'Lucro (R$)', dir: true, larg: 22 },
    ]
    linhas = vs.map(({ v, c }) => [
      String(v.id), `${nm(v.motoristaId)}\n${pl(v.caminhaoId)}`, `${v.origem} > ${v.destino}\n${v.carga}`, `${dataLonga(v.inicio)}\n${v.fim ? dataLonga(v.fim) : 'em viagem'}`,
      c.km == null ? '—' : num(c.km) + (v.kmVazio ? `\n(${num(v.kmVazio)})` : ''), c.consumo ? num(c.consumo, 2) : '—',
      v.frete ? val(v.frete) : 'a confirmar', val(c.diesel), val(c.pedagio), val(c.outros),
      val(c.comissao) + (v.comissaoValor == null ? `\n(${num(v.comissaoPct, v.comissaoPct % 1 ? 2 : 0)}%)` : '\n(valor fixo)'), val(v.adiantamento), v.status === 'encerrada' ? val(c.lucro) : 'em aberto',
    ])
    // Como na tela: o lucro total só conta viagem encerrada.
    total = ['', `${vs.length} ${vs.length === 1 ? 'viagem' : 'viagens'}`, '', '', num(soma(vs, (x) => x.c.km ?? 0)), '', val(soma(vs, (x) => x.v.frete)), val(soma(vs, (x) => x.c.diesel)), val(soma(vs, (x) => x.c.pedagio)), val(soma(vs, (x) => x.c.outros)),
      val(soma(vs, (x) => x.c.comissao)), val(soma(vs, (x) => x.v.adiantamento)), val(soma(vs.filter((x) => x.v.status === 'encerrada'), (x) => x.c.lucro))]
  } else if (tipo === 'despesas') {
    const ds = (await viagensFiltradas({ mes: mes ?? undefined }, null)).flatMap((v) => v.despesas.map((d) => ({ v, d })))
    titulo = 'Despesas'
    colunas = [{ titulo: 'Viagem', larg: 15 }, { titulo: 'Data', larg: 20 }, { titulo: 'Motorista', larg: 42 }, { titulo: 'Caminhão', larg: 20 }, { titulo: 'Tipo', larg: 30 }, { titulo: 'Observação' }, { titulo: 'Litros', dir: true, larg: 16 }, { titulo: 'Quem pagou', larg: 22 }, { titulo: 'Situação', larg: 20 }, { titulo: 'Foto', larg: 12 }, { titulo: 'Valor (R$)', dir: true, larg: 26 }]
    linhas = ds.map(({ v, d }) => [String(v.id), dataLonga(d.data), nm(v.motoristaId), pl(v.caminhaoId), nomeTipo(d.tipo), d.obs ?? '', d.litros ? num(d.litros, 2) : '', d.pagoPor === 'motorista' ? 'Motorista' : 'Empresa', SITUACAO[d.status], d.fotoId ? 'sim' : 'não', val(d.valor)])
    total = ['', '', 'Total sem recusadas', '', '', '', '', '', '', '', val(soma(ds.filter((x) => x.d.status !== 'recusada'), (x) => x.d.valor))]
  } else if (tipo === 'acerto') {
    const m = (mes ??= mesAtual())
    const [vs, lancs, pagos] = await Promise.all([viagensFiltradas({ mes: m, status: 'encerrada' }, null), lancamentosDoMes(m), acertosDoMes(m)])
    const as = ms.map((mo) => ({ mo, pago: pagos.find((x) => x.motoristaId === mo.id), ls: lancs.filter((l) => l.motoristaId === mo.id), a: acerto(vs.filter((v) => v.motoristaId === mo.id), cfg.retornoPct, lancs.filter((l) => l.motoristaId === mo.id)) }))
      .filter((x) => x.a.viagens || x.ls.length)
    titulo = 'Acerto de motoristas'
    colunas = [{ titulo: 'Motorista' }, { titulo: 'Viagens', dir: true, larg: 17 }, { titulo: 'Comissões (R$)', dir: true, larg: 29 }, { titulo: 'Reembolsos (R$)', dir: true, larg: 29 }, { titulo: 'Acréscimos (R$)', dir: true, larg: 29 }, { titulo: 'Adiantamentos (R$)', dir: true, larg: 33 }, { titulo: 'Descontos (R$)', dir: true, larg: 29 }, { titulo: 'Saldo (R$)', dir: true, larg: 29 }, { titulo: 'Situação', larg: 34 }]
    linhas = as.map(({ mo, a, pago }) => [mo.nome, String(a.viagens), val(a.comissao), val(a.reembolso), val(a.acrescimo), val(-a.adiantamento), val(-a.desconto), val(a.saldo),
      pago ? `Pago em ${dataLonga(dataDe(pago.pagoEm))}${pago.valor !== a.saldo ? `\n(foi pago ${val(pago.valor)})` : ''}` : a.saldo < 0 ? 'Motorista devolve' : 'A pagar'])
    total = ['Total', String(soma(as, (x) => x.a.viagens)), ...(['comissao', 'reembolso', 'acrescimo'] as const).map((k) => val(soma(as, (x) => x.a[k]))), val(-soma(as, (x) => x.a.adiantamento)), val(-soma(as, (x) => x.a.desconto)), val(soma(as, (x) => x.a.saldo)), '']
  } else if (tipo === 'manutencoes') {
    const xs = (await manutencoes()).filter((x) => !mes || x.data.startsWith(mes))
    titulo = 'Manutenções'
    colunas = [{ titulo: 'Data', larg: 24 }, { titulo: 'Caminhão', larg: 26 }, { titulo: 'Tipo', larg: 32 }, { titulo: 'Descrição' }, { titulo: 'Imprevisto', larg: 24 }, { titulo: 'Valor (R$)', dir: true, larg: 32 }]
    linhas = xs.map((x) => [dataLonga(x.data), pl(x.caminhaoId), x.tipo, x.descricao, x.imprevisto ? 'sim' : 'não', val(x.valor)])
    total = ['Total', '', '', '', '', val(soma(xs, (x) => x.valor))]
  } else if (tipo === 'documentos') {
    const docs = (await db.select().from(schema.documentos).orderBy(asc(schema.documentos.emitidoEm))).filter((d) => !mes || dataDe(d.emitidoEm).startsWith(mes))
    titulo = 'CT-e e MDF-e'
    colunas = [{ titulo: 'Documento', larg: 26 }, { titulo: 'Emissão', larg: 20 }, { titulo: 'Situação', larg: 28 }, { titulo: 'Viagem', larg: 14 }, { titulo: 'Rota e produto', larg: 46 }, { titulo: 'Remetente / destinatário' }, { titulo: 'Placa', larg: 18 }, { titulo: 'Peso (kg)', dir: true, larg: 20 }, { titulo: 'Valor (R$)', dir: true, larg: 25 }, { titulo: 'Chave de acesso', larg: 40 }]
    linhas = docs.map((d) => [
      `${d.tipo === 'cte' ? 'CT-e' : 'MDF-e'} ${d.numero}\nsérie ${d.serie}`, dataLonga(dataDe(d.emitidoEm)), SITUACAO_DOC[d.situacao] + (d.encerradoEm ? `\nem ${dataCurta(dataDe(d.encerradoEm))}` : ''), d.viagemId ? String(d.viagemId) : '—',
      [[d.origem, d.destino].filter(Boolean).join(' > '), d.produto].filter(Boolean).join('\n'), [d.remetente, d.destinatario].filter(Boolean).join('\n'), d.placa ?? '', d.pesoKg != null ? num(d.pesoKg) : '', d.valor != null ? val(d.valor) : '',
      `${d.chave.slice(0, 22)}\n${d.chave.slice(22)}`,
    ])
  } else return new Response('Tipo inválido', { status: 400 })

  const pdf = gerarPdf({
    titulo, colunas, linhas, total, subtitulo: [mes ? nomeMes(mes) : 'Todos os meses', ...filtros].join(' · '), empresa: cfg.nomeEmpresa, vazio: 'Nenhum registro neste período.',
    geradoEm,
  })
  return enviar(pdf, `${tipo}-${mes ?? 'tudo'}`)
}
