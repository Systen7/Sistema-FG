import { afterEach, describe, expect, it, vi } from 'vitest'
import { SignJWT } from 'jose'
import { problemaSegredo, segredo, tipoDoToken } from '@/lib/token-edge'

vi.mock('server-only', () => ({}))
afterEach(() => vi.unstubAllEnvs())

const BOM = 'segredo-de-teste-local-0123456789'
const EXEMPLO = 'troque-por-um-segredo-longo-e-aleatorio'
const token = (s: string) => new SignJWT({ tipo: 'admin', id: 1, v: 1 }).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode(s))

describe('SESSION_SECRET', () => {
  it('aceita um segredo longo', async () => {
    vi.stubEnv('SESSION_SECRET', BOM)
    expect(problemaSegredo()).toBeNull()
    expect(await tipoDoToken(await token(BOM))).toBe('admin')
    expect(await tipoDoToken(await token(BOM + 'x'))).toBeNull()
  })
  it('recusa vazio ou curto, também na primeira barreira', async () => {
    vi.stubEnv('SESSION_SECRET', '')
    expect(() => segredo()).toThrow()
    vi.stubEnv('SESSION_SECRET', 'curto')
    expect(await tipoDoToken(await token('curto'))).toBeNull()
  })
  it('recusa o valor de exemplo em produção', async () => {
    vi.stubEnv('SESSION_SECRET', EXEMPLO)
    expect(problemaSegredo()).toBeNull()
    vi.stubEnv('NODE_ENV', 'production')
    expect(problemaSegredo()).toMatch(/exemplo/)
    expect(await tipoDoToken(await token(EXEMPLO))).toBeNull()
  })
})

describe('urlBase', () => {
  it('usa APP_URL, depois a prévia, depois produção, depois localhost', async () => {
    const { urlBase } = await import('@/lib/acesso')
    for (const k of ['APP_URL', 'VERCEL_ENV', 'VERCEL_BRANCH_URL', 'VERCEL_URL', 'VERCEL_PROJECT_PRODUCTION_URL']) vi.stubEnv(k, '')
    expect(urlBase()).toBe('http://localhost:3000')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'fg.vercel.app'); vi.stubEnv('VERCEL_URL', 'fg-abc.vercel.app'); vi.stubEnv('VERCEL_ENV', 'production')
    expect(urlBase()).toBe('https://fg.vercel.app')
    vi.stubEnv('VERCEL_ENV', 'preview')
    expect(urlBase()).toBe('https://fg-abc.vercel.app')
    vi.stubEnv('APP_URL', 'https://fretes.com.br/')
    expect(urlBase()).toBe('https://fretes.com.br')
  })
})
