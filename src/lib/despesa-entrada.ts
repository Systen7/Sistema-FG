import 'server-only'
import { eq } from 'drizzle-orm'
import { db, schema as s } from '@/db'
import { apagarArquivos, guardarArquivo } from './armazenamento'
import { erroFoto } from './motorista-regras'

export async function salvarFoto(f: FormData): Promise<string | null | { erro: string }> {
  const foto = f.get('foto')
  if (!(foto instanceof File) || foto.size === 0) return null
  const erro = erroFoto(foto)
  if (erro) return { erro }
  return guardarArquivo(Buffer.from(await foto.arrayBuffer()), foto.type)
}

/** Depois de uma falha ao gravar o gasto: apaga a foto recém-enviada, a não ser que o gasto tenha entrado mesmo assim. */
export async function descartarFoto(id: string | null) {
  if (!id) return
  try {
    const [usada] = await db.select({ id: s.despesas.id }).from(s.despesas).where(eq(s.despesas.fotoId, id))
    if (!usada) await apagarArquivos([id])
  } catch (e) { console.error('Falha ao apagar foto sem gasto', e) }
}
