import { jwtVerify } from 'jose'

export const COOKIE_NOME = 'fg_sessao'

const EXEMPLO = 'troque-por-um-segredo' // começo do valor que vinha no .env.example: é público, então não protege nada

/** O que há de errado com o SESSION_SECRET (null = tudo certo). */
export function problemaSegredo(): string | null {
  const s = process.env.SESSION_SECRET
  if (!s || s.length < 24) return 'Defina SESSION_SECRET no ambiente (pelo menos 24 caracteres).'
  if (process.env.NODE_ENV === 'production' && s.startsWith(EXEMPLO)) return 'O SESSION_SECRET ainda é o valor de exemplo. Gere um novo com: openssl rand -base64 32'
  return null
}
export function segredo() {
  const p = problemaSegredo()
  if (p) throw new Error(p)
  return new TextEncoder().encode(process.env.SESSION_SECRET)
}

export async function tipoDoToken(token: string | undefined): Promise<'admin' | 'motorista' | null> {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, segredo())
    return payload.tipo === 'admin' || payload.tipo === 'motorista' ? payload.tipo : null
  } catch {
    return null
  }
}
