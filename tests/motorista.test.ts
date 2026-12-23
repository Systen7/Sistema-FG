import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dataValida, erroFoto, erroKmFinal, erroKmInicial, lerDespesa, lerKm, violouUnico } from '@/lib/motorista-regras'
import { enviarGasto, listar, sincronizar, type ItemFila } from '@/lib/cliente/fila'

const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f }

describe('regras do motorista', () => {
  it('data precisa existir no calendário', () => {
    expect(['2026-02-28', '2028-02-29'].every(dataValida)).toBe(true)
    expect(['2026-02-31', '2026-02-29', '2026-13-01', '2026-1-1', 'abc', '', null].some(dataValida)).toBe(false)
  })
  it('km: aceita o normal e recusa o zero a mais', () => {
    expect(erroKmInicial(413600, 413550)).toBeNull()
    expect(erroKmInicial(413600, 0)).toBeNull() // caminhão recém-cadastrado, sem km
    expect(erroKmInicial(4136000, 413550)).toMatch(/muito acima/)
    expect(erroKmInicial(413000, 413550)).toMatch(/menor/)
    expect(erroKmInicial(5_000_001, 0)).toMatch(/muito acima/)
    expect(erroKmInicial(lerKm(''), 0)).toMatch(/Digite/)
    expect(erroKmFinal(202500, 201590)).toBeNull()
    expect(erroKmFinal(2025000, 201590)).toMatch(/numa viagem só/)
    expect(erroKmFinal(201590, 201590)).toMatch(/maior/)
  })
  it('gasto: km impossível é recusado; data inexistente é ignorada', () => {
    const base = { tipo: 'Diesel', valor: '100', litros: '50' }
    expect(lerDespesa(fd({ ...base, kmAbastecimento: '99999999999' }))).toHaveProperty('erro')
    expect(lerDespesa(fd({ ...base, kmAbastecimento: '413.600', data: '2026-02-31' }))).toMatchObject({ kmAbastecimento: 413600, data: null })
    expect(lerDespesa(fd({ ...base, kmAbastecimento: '' }))).toMatchObject({ kmAbastecimento: null })
    expect(erroFoto({ type: 'image/jpeg', size: 1000 })).toBeNull()
    expect(erroFoto({ type: '', size: 1000 })).not.toBeNull()
  })
  it('só a violação da restrição certa conta como repetido', () => {
    const e = (cause: unknown) => Object.assign(new Error('Failed query: insert into "despesas" ("client_id")'), { cause })
    expect(violouUnico(e({ code: '23505', constraint_name: 'despesas_client_id_unique' }), 'despesas_client_id_unique')).toBe(true)
    expect(violouUnico(e({ code: '22003' }), 'despesas_client_id_unique')).toBe(false)
    expect(violouUnico(e({ code: '23505', constraint_name: 'outra' }), 'despesas_client_id_unique')).toBe(false)
    expect(violouUnico(e(undefined), 'despesas_client_id_unique')).toBe(false)
  })
})

describe('fila do celular', () => {
  let banco: Map<string, ItemFila>, cheio = false, resposta: () => Response | Promise<Response>
  const enviados: FormData[] = []
  const item = (o: Partial<ItemFila> = {}): ItemFila => ({ clientId: 'a', motoristaId: 1, viagemId: 5, tipo: 'Outros', valor: '10', pagoPor: 'empresa', data: '2026-12-20', criadoEm: 0, ...o })
  const json = (status: number, j: unknown) => () => new Response(JSON.stringify(j), { status })
  beforeEach(() => {
    banco = new Map(); cheio = false; enviados.length = 0
    const loja = { getAll: () => ({ result: [...banco.values()] }), put: (i: ItemFila) => { if (!cheio) banco.set(i.clientId, i); return {} }, delete: (id: string) => { banco.delete(id); return {} } }
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('indexedDB', { open: () => {
      const r: Record<string, unknown> = { result: { close() {}, transaction: (_: string, modo: string) => {
        const t: Record<string, unknown> = { objectStore: () => loja, error: new Error('QuotaExceededError') }
        queueMicrotask(() => (t[cheio && modo === 'readwrite' ? 'onabort' : 'oncomplete'] as () => void)())
        return t
      } } }
      queueMicrotask(() => (r.onsuccess as () => void)())
      return r
    } })
    vi.stubGlobal('fetch', async (_: string, o: { body: FormData }) => { enviados.push(o.body); return resposta() })
  })

  it('já está guardado enquanto envia e sai quando o servidor confirma', async () => {
    let durante = 0
    resposta = () => { durante = banco.size; return json(200, { ok: true })() }
    expect(await enviarGasto(item())).toEqual({ estado: 'enviado' })
    expect([durante, banco.size, enviados[0].get('motoristaId')]).toEqual([1, 0, '1'])
  })
  it('sessão expirada, erro 500 e página que não é do sistema mantêm o gasto', async () => {
    resposta = json(401, { erro: 'Sessão expirada.' })
    expect(await enviarGasto(item())).toEqual({ estado: 'na-fila', semSessao: true })
    expect((await sincronizar(1)).semSessao).toBe(true)
    for (const r of [json(500, { erro: 'x' }), () => new Response('<html>Wi-Fi', { status: 200 }), () => new Response('<html>', { status: 404 }), () => Promise.reject(new Error('rede'))]) {
      resposta = r
      expect(await sincronizar(1)).toEqual({ enviados: 0, recusados: [], semSessao: false })
      expect(await listar()).toHaveLength(1)
    }
    resposta = json(200, { ok: true, repetido: true })
    expect((await sincronizar(2)).enviados).toBe(0) // outro motorista não envia
    expect((await sincronizar(1)).enviados).toBe(1)
    expect(await listar()).toHaveLength(0)
  })
  it('sem sinal: recusa na hora o que o servidor recusaria depois', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    expect((await enviarGasto(item({ tipo: 'Diesel', litros: '5000' }))).estado).toBe('erro')
    expect((await enviarGasto(item({ foto: new Blob(['x'], { type: 'text/plain' }) }))).estado).toBe('erro')
    expect(banco.size).toBe(0)
    expect((await enviarGasto(item())).estado).toBe('na-fila')
    expect([banco.size, enviados.length]).toEqual([1, 0])
  })
  it('memória cheia avisa em vez de travar', async () => {
    cheio = true; resposta = json(500, {})
    expect((await enviarGasto(item())).estado).toBe('erro')
    resposta = json(200, { ok: true })
    expect((await enviarGasto(item())).estado).toBe('enviado')
  })
  it('a sincronização não repete o que a tela está enviando', async () => {
    let solta!: (r: Response) => void
    resposta = () => new Promise<Response>((ok) => { solta = ok })
    const tela = enviarGasto(item())
    await vi.waitFor(() => expect(enviados).toHaveLength(1))
    await sincronizar(1)
    expect(enviados).toHaveLength(1)
    solta(json(200, { ok: true })())
    expect((await tela).estado).toBe('enviado')
  })
})

describe('service worker', () => {
  function sw() {
    const lojas = new Map<string, Map<string, unknown>>(), ouvintes: Record<string, (e: unknown) => void> = {}
    let rede: (u: string) => { ok: boolean; redirected?: boolean; corpo: string }
    const chave = (r: unknown) => (typeof r === 'string' ? r : (r as { url: string }).url)
    const caches = {
      open: async (n: string) => { if (!lojas.has(n)) lojas.set(n, new Map()); const m = lojas.get(n)!; return { put: async (k: unknown, v: unknown) => { m.set(chave(k), v) }, delete: async (k: string) => m.delete(k), match: async (k: unknown) => m.get(chave(k)) } },
      delete: async (n: string) => lojas.delete(n), keys: async () => [...lojas.keys()],
      match: async (k: unknown) => { for (const m of lojas.values()) if (m.has(chave(k))) return m.get(chave(k)) },
    }
    vm.runInNewContext(readFileSync('public/sw.js', 'utf8'), {
      caches, URL, Response, location: { origin: 'http://x' }, self: { addEventListener: (n: string, f: (e: unknown) => void) => { ouvintes[n] = f }, skipWaiting() {}, clients: { claim() {} } },
      fetch: async (r: unknown) => { const x = rede(chave(r).replace('http://x', '')); return { ...x, clone: () => ({ ...x, text: async () => x.corpo }) } },
    })
    return {
      rede: (f: typeof rede) => { rede = f },
      abrir: async (u: string) => { let p!: Promise<{ corpo?: string }>; ouvintes.fetch({ request: { method: 'GET', mode: 'navigate', url: 'http://x' + u }, respondWith: (x: typeof p) => { p = x } }); const r = await p; await new Promise((ok) => setTimeout(ok)); return r.corpo },
      renovar: async (limpar: boolean) => { let p!: Promise<unknown>, ok = false; ouvintes.message({ data: { tipo: 'renovar', limpar }, ports: [{ postMessage: () => { ok = true } }], waitUntil: (x: typeof p) => { p = x } }); await p; return ok },
    }
  }
  const fora = () => { throw new Error('sem sinal') }

  it('correção de gasto não toma o lugar de "Lançar gasto"', async () => {
    const s = sw()
    s.rede((u) => ({ ok: true, corpo: u }))
    for (const u of ['/m', '/m/gasto', '/m/gasto?id=5', '/m/extrato', '/m/extrato?mes=2026-01', '/m?ok=oi']) await s.abrir(u)
    s.rede(fora)
    expect(await s.abrir('/m/gasto')).toBe('/m/gasto')
    expect(await s.abrir('/m/gasto?id=5')).toBe('/m?ok=oi') // volta para a viagem, não abre um gasto novo em branco
    expect(await s.abrir('/m/extrato')).toBe('/m/extrato')
  })
  it('outro motorista: some tudo do anterior; sem viagem, "Lançar gasto" não fica guardada', async () => {
    const s = sw()
    s.rede((u) => ({ ok: true, corpo: 'A' + u }))
    for (const u of ['/m', '/m/gasto', '/m/extrato']) await s.abrir(u)
    s.rede((u) => ({ ok: true, redirected: u === '/m/gasto', corpo: 'B' + u }))
    expect(await s.renovar(true)).toBe(true)
    s.rede(fora)
    for (const u of ['/m', '/m/gasto', '/m/extrato']) expect(await s.abrir(u)).toBe('B/m')
  })
  it('renovar sem sinal não apaga as páginas do mesmo motorista e não confirma', async () => {
    const s = sw()
    s.rede((u) => ({ ok: true, corpo: u }))
    await s.abrir('/m/gasto')
    s.rede(fora)
    expect(await s.renovar(false)).toBe(false)
    expect(await s.abrir('/m/gasto')).toBe('/m/gasto')
    s.rede(() => ({ ok: true, redirected: true, corpo: 'entrar' }))
    expect(await s.renovar(false)).toBe(false) // sessão expirada: tenta de novo depois do login
  })
})
