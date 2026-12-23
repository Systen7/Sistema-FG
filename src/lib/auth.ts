import 'server-only'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { SignJWT, jwtVerify } from 'jose'
import bcrypt from 'bcryptjs'
import { eq, sql } from 'drizzle-orm'
import { db, schema } from '@/db'

import { COOKIE_NOME, segredo } from './token-edge'
export const COOKIE = COOKIE_NOME
const DIA = 86400
const DURACAO = { motorista: 180 * DIA, admin: 30 * DIA }

export type Sessao = { tipo: 'admin' | 'motorista'; id: number; v: number }

export async function assinar(s: Sessao) {
  return new SignJWT({ ...s }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + DURACAO[s.tipo]).sign(segredo())
}
export async function verificar(token: string | undefined): Promise<Sessao | null> {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, segredo())
    if ((payload.tipo === 'admin' || payload.tipo === 'motorista') && typeof payload.id === 'number') return { tipo: payload.tipo, id: payload.id, v: Number(payload.v) || 1 }
  } catch {}
  return null
}

export async function iniciarSessao(s: Sessao) {
  const jar = await cookies()
  jar.set(COOKIE, await assinar(s), {
    httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.NODE_ENV === 'production' && !process.env.INSECURE_COOKIES, maxAge: DURACAO[s.tipo],
  })
}
export async function encerrarSessao() {
  ;(await cookies()).delete(COOKIE)
}

export async function sessaoAtual(): Promise<Sessao | null> {
  return verificar((await cookies()).get(COOKIE)?.value)
}

export async function exigirAdmin() {
  const s = await sessaoAtual()
  if (s?.tipo !== 'admin') redirect('/entrar')
  const [a] = await db.select().from(schema.administradores).where(eq(schema.administradores.id, s.id))
  if (!a || a.versaoSessao !== s.v) redirect('/entrar?saiu=1')
  return a
}

export async function exigirMotorista() {
  const s = await sessaoAtual()
  if (s?.tipo !== 'motorista') redirect('/entrar')
  const [m] = await db.select().from(schema.motoristas).where(eq(schema.motoristas.id, s.id))
  if (!m || !m.ativo || m.versaoSessao !== s.v) redirect('/entrar?saiu=1')
  return m
}

/** Versão para rotas de API: devolve null em vez de redirecionar. */
export async function motoristaDaApi() {
  const s = await sessaoAtual()
  if (s?.tipo !== 'motorista') return null
  const [m] = await db.select().from(schema.motoristas).where(eq(schema.motoristas.id, s.id))
  return m && m.ativo && m.versaoSessao === s.v ? m : null
}
export async function adminDaApi() {
  const s = await sessaoAtual()
  if (s?.tipo !== 'admin') return null
  const [a] = await db.select().from(schema.administradores).where(eq(schema.administradores.id, s.id))
  return a && a.versaoSessao === s.v ? a : null
}

export const hash = (s: string) => bcrypt.hash(s, 10)
export const confere = (s: string, h: string) => bcrypt.compare(s, h)

// Bloqueio após tentativas erradas: 5 erros seguidos travam por 15 minutos.
const LIMITE = 5, BLOQUEIO_MIN = 15
/**
 * Conta a tentativa ANTES de conferir o PIN ou a senha, num comando só: pedidos ao mesmo tempo não passam do limite.
 * espera > 0: bloqueado, não confira nada. Se a senha estiver certa, chame limparFalhas.
 */
export async function reservarTentativa(chave: string): Promise<{ espera: number; restam: number }> {
  const t = schema.tentativasLogin
  const [r] = await db.insert(t).values({ chave, falhas: 1 }).onConflictDoUpdate({
    target: t.chave,
    set: {
      falhas: sql`case when ${t.bloqueadoAte} is null then ${t.falhas} + 1 else 1 end`,
      bloqueadoAte: sql`case when ${t.bloqueadoAte} is null and ${t.falhas} + 1 >= ${LIMITE} then now() + ${BLOQUEIO_MIN} * interval '1 minute' end`,
    },
    setWhere: sql`${t.bloqueadoAte} is null or ${t.bloqueadoAte} <= now()`,
  }).returning({ falhas: t.falhas })
  if (r) return { espera: 0, restam: Math.max(0, LIMITE - r.falhas) }
  const [b] = await db.select().from(t).where(eq(t.chave, chave))
  return { espera: Math.max(1, Math.ceil(((b?.bloqueadoAte?.getTime() ?? 0) - Date.now()) / 60000)), restam: 0 }
}
export async function limparFalhas(chave: string) {
  await db.delete(schema.tentativasLogin).where(eq(schema.tentativasLogin.chave, chave))
}
