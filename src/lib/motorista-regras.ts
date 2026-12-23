// Regras do app do motorista sem banco nem servidor: o celular confere antes de guardar na fila e o servidor confere de novo.
import { TIPOS_DESPESA, lerNumero, lerReais, num } from './format'

export const KM_MAX = 5_000_000
/** Maior salto de km aceito numa viagem ou entre duas viagens: pega o zero digitado a mais. */
export const KM_SALTO = 15_000
// A Vercel aceita até 4,5 MB por envio; a foto já chega reduzida pelo celular (cerca de 150 KB).
export const MAX_FOTO = 4 * 1024 * 1024

export type EntradaDespesa = {
  tipo: string; valor: number; litros: number | null; kmAbastecimento: number | null; obs: string | null; pagoPor: 'empresa' | 'motorista'; data: string | null
}

/** AAAA-MM-DD que existe no calendário (31/02 não passa). */
export function dataValida(d: unknown): d is string {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const x = new Date(d + 'T12:00:00Z')
  return !Number.isNaN(x.getTime()) && x.toISOString().slice(0, 10) === d
}

/** Lê e valida os campos de uma despesa vindos de um formulário. */
export function lerDespesa(f: FormData): EntradaDespesa | { erro: string } {
  const tipo = String(f.get('tipo') ?? '')
  if (!(TIPOS_DESPESA as readonly string[]).includes(tipo)) return { erro: 'Escolha o tipo do gasto.' }
  const valor = lerReais(f.get('valor'))
  if (!valor || valor <= 0) return { erro: 'Informe o valor.' }
  if (valor > 5_000_000) return { erro: 'Valor muito alto. Confira o número digitado.' }
  const litros = tipo === 'Diesel' ? lerNumero(f.get('litros')) : null
  if (tipo === 'Diesel' && (!litros || litros <= 0)) return { erro: 'Informe quantos litros abasteceu.' }
  if (litros && litros > 2000) return { erro: 'Litros acima do possível para um tanque. Confira.' }
  const km = lerNumero(f.get('kmAbastecimento'))
  if (km !== null && (km < 0 || km > KM_MAX)) return { erro: 'Km do abastecimento fora do possível. Confira o número digitado.' }
  const pago = f.get('pagoPor') === 'motorista' ? 'motorista' : 'empresa'
  const obs = String(f.get('obs') ?? '').trim().slice(0, 200) || null
  const data = f.get('data')
  return { tipo, valor, litros, kmAbastecimento: km ? Math.round(km) : null, obs, pagoPor: pago, data: dataValida(data) ? data : null }
}

export function erroFoto(foto: { type: string; size: number }): string | null {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(foto.type)) return 'A foto precisa ser uma imagem.'
  return foto.size > MAX_FOTO ? 'Foto muito grande.' : null
}

export function lerKm(v: unknown): number | null {
  const n = lerNumero(v)
  return n === null ? null : Math.round(n)
}
export function erroKmInicial(km: number | null, ultimo: number): string | null {
  if (!km || km <= 0) return 'Digite o km do caminhão.'
  if (km < ultimo) return `O km não pode ser menor que o último registrado (${num(ultimo)}). Se o registro estiver errado, fale com o escritório.`
  if (km > KM_MAX || (ultimo > 0 && km - ultimo > KM_SALTO)) return `O km está muito acima do último registrado (${num(ultimo)}). Confira se não digitou um número a mais. Se estiver certo, fale com o escritório.`
  return null
}
export function erroKmFinal(km: number | null, inicial: number): string | null {
  if (!km || km <= inicial) return `O km final precisa ser maior que o inicial (${num(inicial)}).`
  if (km > KM_MAX || km - inicial > KM_SALTO) return `Daria ${num(km - inicial)} km numa viagem só. Confira se não digitou um número a mais. Se estiver certo, fale com o escritório.`
  return null
}

/** O erro do banco é a violação desta restrição única? O nome só vem em "cause"; a mensagem traz o SQL inteiro e engana. */
export function violouUnico(e: unknown, restricao: string): boolean {
  for (let x = e as { code?: unknown; constraint_name?: unknown; cause?: unknown } | undefined, i = 0; x && typeof x === 'object' && i < 5; x = x.cause as typeof x, i++)
    if (x.code === '23505' && x.constraint_name === restricao) return true
  return false
}
