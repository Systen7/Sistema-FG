import { describe, expect, it } from 'vitest'
import { resolverConta } from '@/lib/conta'
import { acerto, calcViagem, type ViagemCompleta } from '@/lib/calc'

describe('contas nos campos de valor', () => {
  it.each([
    ['1500+200-50', 165000], ['1.500,50', 150050], ['1500.50', 150050], ['R$ 1.234,56', 123456], ['1000-10%', 90000], ['1000+10%', 110000], ['1000*10%', 10000],
    ['2×(100+50)', 30000], ['100/4', 2500], ['100-150', -5000], ['0,1+0,2', 30], ['1,005*100', 10050], ['10-2-3', 500], ['0', 0], ['-50+100', 5000],
  ])('%s', (t, c) => expect(resolverConta(t)).toBe(c))
  it.each(['', '1500+', '10/0', '1,2,3', '(10', 'abc', '10)', '1.50.0', 'alert(1)', '99999999999'])('recusa "%s"', (t) => expect(resolverConta(t)).toBeNull())
})

describe('comissão em valor fixo e lançamentos do acerto', () => {
  const v = (o: Partial<ViagemCompleta> = {}) => ({
    id: 1, motoristaId: 1, caminhaoId: 1, origem: 'A', destino: 'B', carga: 'Soja', frete: 1_000_000, comissaoPct: 10, comissaoValor: null, adiantamento: 20_000,
    inicio: '2026-09-01', fim: '2026-09-03', kmInicial: 1000, kmFinal: 2000, kmVazio: 0, status: 'encerrada', criadoEm: new Date(), despesas: [], ...o,
  }) as ViagemCompleta
  it('valor digitado vale sobre o percentual, inclusive zero, e muda o lucro', () => {
    expect(calcViagem(v({ comissaoValor: 123_45 }), 60)).toMatchObject({ comissao: 12_345, lucro: 1_000_000 - 12_345 })
    expect(calcViagem(v({ comissaoValor: 0 }), 60).comissao).toBe(0)
  })
  it('saldo soma acréscimos e tira adiantamentos e descontos', () => {
    const a = acerto([v()], 60, [{ tipo: 'adiantamento', valor: 5_000 }, { tipo: 'desconto', valor: 3_000 }, { tipo: 'acrescimo', valor: 1_000 }])
    expect(a).toMatchObject({ comissao: 100_000, adiantamento: 25_000, desconto: 3_000, acrescimo: 1_000, saldo: 73_000 })
  })
})
