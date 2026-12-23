import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db, schema as s } from '@/db'

export const DIAS_LINK = 7
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

/** Cria um link de acesso novo e invalida os anteriores do motorista. */
export async function novoLink(motoristaId: number) {
  const token = randomBytes(18).toString('base64url')
  await db.transaction(async (tx) => {
    await tx.delete(s.linksAcesso).where(eq(s.linksAcesso.motoristaId, motoristaId))
    await tx.insert(s.linksAcesso).values({ tokenHash: hashToken(token), motoristaId, expiraEm: new Date(Date.now() + DIAS_LINK * 864e5) })
  })
  return `${urlBase()}/acesso/${token}`
}

/** Endereço público do sistema: APP_URL, ou o domínio que a Vercel informa (numa prévia, o da própria prévia). */
export function urlBase() {
  const e = process.env, v = (e.VERCEL_ENV === 'preview' && (e.VERCEL_BRANCH_URL || e.VERCEL_URL)) || e.VERCEL_PROJECT_PRODUCTION_URL
  return (e.APP_URL || (v ? `https://${v}` : 'http://localhost:3000')).replace(/\/$/, '')
}
