'use server'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { and, eq, sql } from 'drizzle-orm'
import { db, schema as s } from '@/db'
import { exigirMotorista, confere, hash, iniciarSessao, limparFalhas, reservarTentativa } from '@/lib/auth'
import { viagemAtiva } from '@/lib/dados'
import { dias, hoje } from '@/lib/datas'
import { lerReais } from '@/lib/format'
import { dataValida, erroKmFinal, erroKmInicial, lerKm, violouUnico } from '@/lib/motorista-regras'
import { registrar } from '@/lib/audit'

export type Resp = { erro?: string; campo?: string } | undefined
const okUrl = (t: string) => '/m?ok=' + encodeURIComponent(t)

export async function iniciarViagem(f: FormData): Promise<Resp> {
  const m = await exigirMotorista()
  if (!m.caminhaoId) return { erro: 'Você está sem caminhão no cadastro. Fale com o escritório.' }
  if (await viagemAtiva(m.id)) return { erro: 'Você já tem uma viagem em andamento. Encerre antes de iniciar outra.' }
  const caminhaoId = m.caminhaoId
  const origem = String(f.get('origem') ?? '').trim().slice(0, 80)
  const destino = String(f.get('destino') ?? '').trim().slice(0, 80)
  const carga = String(f.get('carga') ?? '').trim().slice(0, 80)
  if (!origem) return { erro: 'Digite a cidade de origem.', campo: 'origem' }
  if (!destino) return { erro: 'Digite a cidade de destino.', campo: 'destino' }
  if (!carga) return { erro: 'Digite a carga.', campo: 'carga' }
  const semFrete = f.get('semFrete') === '1'
  const frete = semFrete ? 0 : lerReais(f.get('frete'))
  if (frete === null || (!semFrete && frete <= 0)) return { erro: 'Digite o valor do frete ou marque que não sabe.', campo: 'frete' }
  const km = lerKm(f.get('km')) ?? 0
  const inicio = String(f.get('inicio') ?? '') || hoje()
  if (!dataValida(inicio)) return { erro: 'Data de saída inválida. Confira o dia.' }
  if (inicio > hoje()) return { erro: 'A data de saída não pode ser no futuro.' }
  if (dias(inicio, hoje()) > 90) return { erro: 'A data de saída é de mais de 90 dias atrás. Confira o ano ou fale com o escritório.' }
  try {
    // O caminhão fica travado até gravar: dois motoristas não iniciam com o mesmo caminhão ao mesmo tempo.
    const r = await db.transaction(async (tx) => {
      const [cam] = await tx.select().from(s.caminhoes).where(eq(s.caminhoes.id, caminhaoId)).for('update')
      if (!cam?.ativo) return { erro: 'O seu caminhão está desativado no cadastro. Fale com o escritório.' }
      const [outra] = await tx.select({ m: s.viagens.motoristaId }).from(s.viagens).where(and(eq(s.viagens.caminhaoId, cam.id), eq(s.viagens.status, 'andamento')))
      if (outra) return { erro: outra.m === m.id ? 'Você já tem uma viagem em andamento.' : `O caminhão ${cam.placa} já está em viagem com outro motorista. Fale com o escritório.` }
      const erroKm = erroKmInicial(km, cam.km)
      if (erroKm) return { erro: erroKm, campo: 'km' }
      const [v] = await tx.insert(s.viagens).values({
        motoristaId: m.id, caminhaoId: cam.id, origem, destino, carga, frete, comissaoPct: m.comissaoPct, inicio, kmInicial: km, status: 'andamento',
      }).returning()
      await tx.update(s.caminhoes).set({ km }).where(eq(s.caminhoes.id, cam.id))
      return { id: v.id }
    })
    if ('erro' in r) return r
    await registrar('motorista:' + m.id, 'iniciou', 'viagem', r.id, { origem, destino, frete })
  } catch (e) {
    if (violouUnico(e, 'viagem_ativa_por_motorista')) return { erro: 'Você já tem uma viagem em andamento.' }
    throw e
  }
  revalidatePath('/m')
  redirect(okUrl('Viagem iniciada. Boa viagem!'))
}

export async function encerrarViagem(f: FormData): Promise<Resp> {
  const m = await exigirMotorista()
  const v = await viagemAtiva(m.id)
  if (!v) redirect('/m')
  const kmFinal = lerKm(f.get('kmFinal')) ?? 0
  const erroKm = erroKmFinal(kmFinal, v.kmInicial)
  if (erroKm) return { erro: erroKm, campo: 'kmFinal' }
  const vazio = f.get('voltouVazio') === '1' ? lerKm(f.get('kmVazio')) ?? 0 : 0
  if (vazio < 0 || vazio >= kmFinal - v.kmInicial) return { erro: 'O km rodado vazio precisa ser menor que o total da viagem.', campo: 'kmVazio' }
  const fim = String(f.get('fim') ?? '') || hoje()
  if (!dataValida(fim)) return { erro: 'Data de chegada inválida. Confira o dia.' }
  if (fim < v.inicio) return { erro: 'A chegada não pode ser antes do início da viagem.' }
  if (fim > hoje()) return { erro: 'A data de chegada não pode ser no futuro.' }
  const encerrou = await db.transaction(async (tx) => {
    const [x] = await tx.update(s.viagens).set({ kmFinal, kmVazio: vazio, fim, status: 'encerrada' })
      .where(and(eq(s.viagens.id, v.id), eq(s.viagens.status, 'andamento'))).returning({ id: s.viagens.id })
    if (x) await tx.update(s.caminhoes).set({ km: sql`greatest(${s.caminhoes.km}, ${kmFinal})` }).where(eq(s.caminhoes.id, v.caminhaoId))
    return !!x
  })
  if (!encerrou) redirect('/m') // outro toque ou o escritório encerrou antes
  await registrar('motorista:' + m.id, 'encerrou', 'viagem', v.id, { kmFinal, vazio, fim })
  revalidatePath('/m')
  redirect('/m/extrato?ok=' + encodeURIComponent('Viagem encerrada. Confira seu extrato.'))
}

export async function trocarPin(f: FormData): Promise<Resp> {
  const m = await exigirMotorista()
  const atual = String(f.get('atual') ?? ''), novo = String(f.get('novo') ?? ''), conf = String(f.get('confirma') ?? '')
  if (!/^\d{4}$/.test(atual)) return { erro: 'O PIN atual não confere.', campo: 'atual' }
  const { espera } = await reservarTentativa('pin:' + m.id)
  if (espera) return { erro: `Muitas tentativas erradas. Tente de novo em ${espera} min.`, campo: 'atual' }
  if (!(await confere(atual, m.pinHash))) return { erro: 'O PIN atual não confere.', campo: 'atual' }
  await limparFalhas('pin:' + m.id)
  if (!/^\d{4}$/.test(novo)) return { erro: 'O novo PIN precisa ter 4 números.', campo: 'novo' }
  if (/^(\d)\1{3}$/.test(novo) || ['1234', '4321', '0123'].includes(novo)) return { erro: 'Escolha um PIN menos óbvio.', campo: 'novo' }
  if (novo !== conf) return { erro: 'A confirmação não bate com o novo PIN.', campo: 'confirma' }
  // PIN novo derruba os outros aparelhos e o link de acesso antigo; só este celular continua conectado.
  const pinHash = await hash(novo)
  const v = await db.transaction(async (tx) => {
    const [x] = await tx.update(s.motoristas).set({ pinHash, versaoSessao: sql`${s.motoristas.versaoSessao} + 1` }).where(eq(s.motoristas.id, m.id)).returning({ v: s.motoristas.versaoSessao })
    await tx.delete(s.linksAcesso).where(eq(s.linksAcesso.motoristaId, m.id))
    return x.v
  })
  await iniciarSessao({ tipo: 'motorista', id: m.id, v })
  await registrar('motorista:' + m.id, 'trocou o PIN', 'motorista', m.id)
  redirect('/m/conta?ok=' + encodeURIComponent('PIN alterado'))
}
