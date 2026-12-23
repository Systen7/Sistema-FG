'use client'
// Fila de gastos para quando o celular está sem sinal.
// Cada lançamento ganha um clientId no aparelho; o servidor ignora repetições, então reenviar é seguro.

import { erroFoto, lerDespesa } from '@/lib/motorista-regras'

export type ItemFila = {
  clientId: string; motoristaId: number; viagemId: number; tipo: string; valor: string; litros?: string; kmAbastecimento?: string
  obs?: string; pagoPor: string; data: string; foto?: Blob | null; criadoEm: number
}

const DB = 'fg-motorista', STORE = 'fila', EVENTO = 'fg:fila'

function abrir(): Promise<IDBDatabase> {
  return new Promise((ok, falha) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'clientId' })
    r.onsuccess = () => ok(r.result)
    r.onerror = () => falha(r.error)
  })
}
async function tx<T>(modo: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await abrir()
  return new Promise((ok, falha) => {
    const t = db.transaction(STORE, modo)
    const r = f(t.objectStore(STORE))
    t.oncomplete = () => { ok(r.result); db.close() }
    // Memória cheia cancela a transação sem passar por onerror; sem isto a tela ficaria esperando para sempre.
    t.onerror = t.onabort = () => { falha(t.error); db.close() }
  })
}
export const listar = () => tx<ItemFila[]>('readonly', (s) => s.getAll() as IDBRequest<ItemFila[]>).catch(() => [] as ItemFila[])
const guardar = (i: ItemFila) => tx('readwrite', (s) => s.put(i))
const remover = (id: string) => tx('readwrite', (s) => s.delete(id))
const avisar = () => window.dispatchEvent(new Event(EVENTO))
export const aoMudar = (f: () => void) => { window.addEventListener(EVENTO, f); return () => window.removeEventListener(EVENTO, f) }

export function novoId() {
  return (crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2))
}

function formData(i: ItemFila) {
  const f = new FormData()
  for (const [k, v] of Object.entries(i)) if (v != null && k !== 'foto' && k !== 'criadoEm') f.set(k, String(v))
  if (i.foto) f.set('foto', i.foto, 'comprovante.jpg')
  return f
}

type Envio = 'ok' | 'sem-rede' | 'sessao' | 'depois' | { erro: string }
/** Um envio ao servidor. Só tira da fila quem recebeu a resposta do próprio sistema (nunca uma página de erro ou de login de Wi-Fi). */
async function postar(i: ItemFila): Promise<Envio> {
  let r: Response
  try { r = await fetch('/api/m/despesas', { method: 'POST', body: formData(i), signal: AbortSignal.timeout?.(90000) }) } catch { return 'sem-rede' }
  const j = await r.json().catch(() => null)
  if (r.ok && j?.ok) return 'ok'
  if (r.status === 401) return 'sessao'
  if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 && j?.erro) return { erro: j.erro }
  return 'depois'
}

export type Resultado = { estado: 'enviado' } | { estado: 'na-fila'; semSessao?: boolean } | { estado: 'erro'; erro: string }

const enviando = new Set<string>() // em envio pela tela agora: a sincronização não repete

/** Tenta enviar agora; sem sinal, fica guardado no aparelho e vai depois sozinho. */
export async function enviarGasto(i: ItemFila): Promise<Resultado> {
  // Confere aqui o mesmo que o servidor: sem sinal, uma recusa só apareceria depois, com o gasto já fora da tela.
  const e = lerDespesa(formData(i))
  if ('erro' in e) return { estado: 'erro', erro: e.erro }
  const ef = i.foto ? erroFoto(i.foto) : null
  if (ef) return { estado: 'erro', erro: ef + ' Tire outra ou envie sem foto.' }
  enviando.add(i.clientId)
  try {
    // Guarda antes de enviar: se o app fechar no meio do envio, o gasto não se perde.
    const guardado = await guardar(i).then(() => true, () => false)
    const r = navigator.onLine ? await postar(i) : 'sem-rede'
    if (r === 'ok' || typeof r === 'object') {
      await remover(i.clientId).catch(() => {})
      return r === 'ok' ? { estado: 'enviado' } : { estado: 'erro', erro: r.erro }
    }
    if (guardado) return { estado: 'na-fila', semSessao: r === 'sessao' }
    return { estado: 'erro', erro: 'O gasto não foi enviado e o celular não deixou guardar (memória cheia?). Não feche esta tela: tente de novo quando tiver sinal.' }
  } finally {
    enviando.delete(i.clientId)
    avisar()
  }
}

let rodando = false
export type Sincronia = { enviados: number; recusados: string[]; semSessao: boolean }
/** Envia o que ficou guardado por este motorista. Itens de outro motorista no mesmo celular ficam esperando o dono entrar. */
export async function sincronizar(motoristaId: number): Promise<Sincronia> {
  const r: Sincronia = { enviados: 0, recusados: [], semSessao: false }
  if (rodando || !navigator.onLine) return r
  rodando = true
  try {
    for (const i of await listar()) {
      if (i.motoristaId != null && i.motoristaId !== motoristaId) continue // itens antigos, sem dono gravado, vão com quem estiver conectado
      if (enviando.has(i.clientId)) continue
      const e = await postar(i)
      if (e === 'sem-rede') break
      if (e === 'sessao') { r.semSessao = true; break }
      if (e === 'depois') continue
      await remover(i.clientId).catch(() => {})
      if (e === 'ok') r.enviados++
      // Recusa definitiva (ex.: viagem apagada pelo escritório): sai da fila, mas o motorista é avisado.
      else r.recusados.push(`${i.tipo === 'Diesel' ? 'Combustível' : i.tipo} de R$ ${i.valor.replace('.', ',')}: ${e.erro}`)
    }
  } finally {
    rodando = false
    avisar()
  }
  return r
}

/** Data de hoje no fuso da empresa, calculada no celular na hora do lançamento. */
export function hojeLocal() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

/** Reduz a foto no próprio celular (máx. 1600 px, JPEG) para enviar rápido mesmo com sinal fraco. */
export async function reduzirFoto(arq: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(arq, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    const esc = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * esc); c.height = Math.round(bmp.height * esc)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    bmp.close?.()
    const b = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.72))
    return b ?? arq
  } catch {
    return arq
  }
}
