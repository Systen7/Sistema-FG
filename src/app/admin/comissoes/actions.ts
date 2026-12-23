'use server'
import { revalidatePath } from 'next/cache'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, schema as s } from '@/db'
import { exigirAdmin } from '@/lib/auth'
import { registrar } from '@/lib/audit'
import { mesValido } from '@/lib/datas'

const id = z.number().int().positive()
const dinheiro = z.number().int().min(0).max(1_000_000_000)
const pct = z.number().min(0).max(100)
const Lanc = z.object({ tipo: z.enum(['adiantamento', 'desconto', 'acrescimo']), descricao: z.string().trim().min(1).max(120), valor: dinheiro.min(1) })
const LancAntes = z.object({ tipo: Lanc.shape.tipo, descricao: z.string(), valor: z.number().int() })
const Entrada = z.object({
  viagens: z.array(z.object({
    id, comissaoPct: pct, comissaoValor: dinheiro.nullable(), adiantamento: dinheiro,
    // O que estava na tela ao abrir: se outra pessoa mudou nesse meio-tempo, não sobrescreve.
    antes: z.object({ comissaoPct: pct, comissaoValor: dinheiro.nullable(), adiantamento: dinheiro }),
  })).max(500),
  lancamentos: z.array(Lanc.extend({ id: id.nullable(), antes: LancAntes.nullable() })).max(200),
  removidos: z.array(LancAntes.extend({ id })).max(200),
})
export type EntradaComissoes = z.input<typeof Entrada>

class Aviso extends Error {}

/** Grava de uma vez as comissões, adiantamentos e lançamentos do motorista no mês. Tudo ou nada. */
export async function salvarComissoes(motoristaId: number, mes: string, dados: EntradaComissoes): Promise<{ erro?: string }> {
  const a = await exigirAdmin()
  const e = Entrada.safeParse(dados)
  if (!mesValido(mes) || !e.success) return { erro: 'Confira os valores: há algum campo vazio ou inválido.' }
  const { viagens, lancamentos, removidos } = e.data
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${motoristaId})`) // o mesmo cadeado de "Marcar como pago"
      const [pago] = await tx.select().from(s.acertos).where(and(eq(s.acertos.motoristaId, motoristaId), eq(s.acertos.mes, mes)))
      if (pago) throw new Aviso('Este acerto já está marcado como pago. Reabra o acerto para poder mudar os valores.')
      for (const v of viagens) {
        const r = await tx.update(s.viagens).set({ comissaoPct: v.comissaoPct, comissaoValor: v.comissaoValor, adiantamento: v.adiantamento }).where(and(
          eq(s.viagens.id, v.id), eq(s.viagens.motoristaId, motoristaId), sql`to_char(${s.viagens.inicio}, 'YYYY-MM') = ${mes}`,
          eq(s.viagens.comissaoPct, v.antes.comissaoPct), eq(s.viagens.adiantamento, v.antes.adiantamento), sql`${s.viagens.comissaoValor} is not distinct from ${v.antes.comissaoValor}::integer`,
        )).returning({ id: s.viagens.id })
        if (!r.length) throw new Aviso(`A viagem ${v.id} foi alterada por outra pessoa. Recarregue a página e confira antes de salvar.`)
      }
      const meu = and(eq(s.lancamentosAcerto.motoristaId, motoristaId), eq(s.lancamentosAcerto.mes, mes))
      const igual = (lid: number, x: z.infer<typeof LancAntes>) => and(meu, eq(s.lancamentosAcerto.id, lid), eq(s.lancamentosAcerto.tipo, x.tipo), eq(s.lancamentosAcerto.descricao, x.descricao), eq(s.lancamentosAcerto.valor, x.valor))
      const mudou = () => new Aviso('Um dos valores avulsos foi alterado por outra pessoa. Recarregue a página e confira antes de salvar.')
      for (const x of removidos) if (!(await tx.delete(s.lancamentosAcerto).where(igual(x.id, x)).returning({ id: s.lancamentosAcerto.id })).length) throw mudou()
      for (const { id: lid, antes, ...l } of lancamentos) {
        if (lid == null || !antes) { await tx.insert(s.lancamentosAcerto).values({ ...l, motoristaId, mes }); continue }
        const r = await tx.update(s.lancamentosAcerto).set(l).where(igual(lid, antes)).returning({ id: s.lancamentosAcerto.id })
        if (!r.length) throw mudou()
      }
    })
  } catch (err) {
    if (err instanceof Aviso) return { erro: err.message }
    if (String((err as { cause?: unknown })?.cause ?? err).includes('foreign key')) return { erro: 'Motorista não encontrado.' }
    throw err
  }
  const autor = 'admin:' + a.id
  for (const v of viagens) await registrar(autor, 'ajustou comissão/adiantamento', 'viagem', v.id, { antes: v.antes, depois: { comissaoPct: v.comissaoPct, comissaoValor: v.comissaoValor, adiantamento: v.adiantamento } })
  if (lancamentos.length || removidos.length) await registrar(autor, 'alterou lançamentos', 'acerto', `${motoristaId}/${mes}`, { lancamentos, removidos })
  revalidatePath('/admin', 'layout')
  revalidatePath('/m', 'layout')
  return {}
}
