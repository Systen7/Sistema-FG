'use server'
import { redirect } from 'next/navigation'
import { eq } from 'drizzle-orm'
import { db, schema as s } from '@/db'
import { confere, iniciarSessao, limparFalhas, reservarTentativa, encerrarSessao } from '@/lib/auth'
import { problemaSegredo } from '@/lib/token-edge'
import { soDigitos } from '@/lib/format'

export type Resp = { erro?: string; restam?: number } | undefined

export async function entrarMotorista(telefone: string, pin: string): Promise<Resp> {
  const tel = soDigitos(telefone)
  if (tel.length < 10 || tel.length > 11) return { erro: 'Digite o celular com DDD.' }
  if (!/^\d{4}$/.test(pin)) return { erro: 'O PIN tem 4 números.' }
  const falta = problemaSegredo()
  if (falta) return { erro: falta }
  const chave = 'tel:' + tel
  const { espera, restam } = await reservarTentativa(chave)
  if (espera) return { erro: `Muitas tentativas erradas. Tente de novo em ${espera} min ou peça ajuda ao escritório.` }
  const [m] = await db.select().from(s.motoristas).where(eq(s.motoristas.telefone, tel))
  if (!m || !m.ativo || !(await confere(pin, m.pinHash))) {
    return { erro: restam > 0 ? 'Celular ou PIN não conferem.' : 'Muitas tentativas erradas. Aguarde 15 min.', restam }
  }
  await limparFalhas(chave)
  await iniciarSessao({ tipo: 'motorista', id: m.id, v: m.versaoSessao })
  redirect('/m')
}

export async function entrarAdmin(usuario: string, senha: string): Promise<Resp> {
  const u = usuario.trim().toLowerCase()
  if (!u || !senha) return { erro: 'Preencha usuário e senha.' }
  if (u.length > 100) return { erro: 'Usuário ou senha incorretos.' }
  const falta = problemaSegredo()
  if (falta) return { erro: falta }
  const chave = 'adm:' + u
  const { espera } = await reservarTentativa(chave)
  if (espera) return { erro: `Muitas tentativas erradas. Tente de novo em ${espera} min.` }
  const [a] = await db.select().from(s.administradores).where(eq(s.administradores.usuario, u))
  if (!a || !(await confere(senha, a.senhaHash))) return { erro: 'Usuário ou senha incorretos.' }
  await limparFalhas(chave)
  await iniciarSessao({ tipo: 'admin', id: a.id, v: a.versaoSessao })
  redirect('/admin')
}

export async function sair() {
  await encerrarSessao()
  redirect('/entrar')
}
