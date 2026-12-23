'use server'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { and, eq } from 'drizzle-orm'
import { db, schema as s } from '@/db'
import { exigirAdmin } from '@/lib/auth'
import { importarArquivos, anexarPdf, avisoCtes, ligarDocumento, type ResultadoArquivo } from '@/lib/documentos'
import { apagarArquivos } from '@/lib/armazenamento'
import { registrar } from '@/lib/audit'
import { impedeEncerrar, impedeReabrir } from '@/lib/fiscal'
import { reais } from '@/lib/format'

const comMsg = (url: string, msg: string) => url + (url.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent(msg)
const comErro = (url: string, msg: string) => url + (url.includes('?') ? '&' : '?') + 'erro=' + encodeURIComponent(msg)
const viagemExiste = async (id: number) => (await db.select({ id: s.viagens.id }).from(s.viagens).where(eq(s.viagens.id, id))).length > 0
const SUMIU = 'O documento não está mais no sistema.'
const atualizar = () => { revalidatePath('/admin', 'layout'); revalidatePath('/m', 'layout') }

export type EstadoImport = { resultados?: ResultadoArquivo[]; erro?: string } | undefined

export async function importarDocumentos(viagemId: number | null, _: EstadoImport, f: FormData): Promise<EstadoImport> {
  const a = await exigirAdmin()
  const arquivos = f.getAll('arquivos').filter((x): x is File => x instanceof File && x.size > 0)
  if (!arquivos.length) return { erro: 'Escolha um ou mais arquivos XML ou PDF.' }
  if (arquivos.length > 50) return { erro: 'Envie no máximo 50 arquivos por vez.' }
  if (viagemId && !(await viagemExiste(viagemId))) return { erro: 'Esta viagem foi excluída. Importe os arquivos pela tela de Documentos fiscais.' }
  const resultados = await importarArquivos(arquivos, viagemId, 'admin:' + a.id)
  atualizar()
  return { resultados }
}

export async function ligarDoc(id: number, voltar: string, f: FormData) {
  const a = await exigirAdmin()
  const v = Number(f.get('viagemId')) || null
  if (v && !(await viagemExiste(v))) redirect(comErro(voltar, `A viagem ${v} não existe mais`))
  const { doc, ctesEmOutra } = await ligarDocumento(id, v)
  if (!doc) redirect(comErro(voltar, SUMIU))
  await registrar('admin:' + a.id, v ? 'ligou à viagem' : 'desligou da viagem', 'documento', id, { viagemId: v })
  atualizar()
  redirect(comMsg(voltar, v ? `Documento ligado à viagem ${v}.${avisoCtes(ctesEmOutra)}` : 'Documento desligado da viagem'))
}

export async function marcarEncerrado(id: number, voltar: string) {
  const a = await exigirAdmin()
  const [d] = await db.select().from(s.documentos).where(eq(s.documentos.id, id))
  const impede = !d ? SUMIU : impedeEncerrar(d) ?? (d.situacao === 'encerrado' ? 'O MDF-e já estava encerrado.' : d.situacao === 'sem_protocolo' ? 'O MDF-e está sem protocolo da SEFAZ. Importe primeiro o XML autorizado.' : null)
  if (impede) { atualizar(); redirect(comErro(voltar, impede)) }
  const r = await db.update(s.documentos).set({ situacao: 'encerrado', encerradoEm: new Date() }).where(and(eq(s.documentos.id, id), eq(s.documentos.situacao, 'autorizado'))).returning({ id: s.documentos.id })
  if (!r.length) { atualizar(); redirect(comErro(voltar, 'A situação do documento mudou. Confira e tente de novo.')) }
  await registrar('admin:' + a.id, 'marcou como encerrado', 'documento', id)
  atualizar()
  redirect(comMsg(voltar, 'MDF-e marcado como encerrado'))
}

export async function reabrirDoc(id: number, voltar: string) {
  const a = await exigirAdmin()
  const [d] = await db.select().from(s.documentos).where(eq(s.documentos.id, id))
  const impede = !d ? SUMIU : impedeReabrir(d)
  if (impede) { atualizar(); redirect(comErro(voltar, impede)) }
  // sem protocolo guardado (encerrado por evento antes do XML autorizado), volta a "sem protocolo"
  const r = await db.update(s.documentos).set({ situacao: d.protocolo ? 'autorizado' : 'sem_protocolo', encerradoEm: null }).where(and(eq(s.documentos.id, id), eq(s.documentos.situacao, 'encerrado'))).returning({ id: s.documentos.id })
  if (!r.length) { atualizar(); redirect(comErro(voltar, 'A situação do documento mudou. Confira e tente de novo.')) }
  await registrar('admin:' + a.id, 'desfez encerramento', 'documento', id)
  atualizar()
  redirect(comMsg(voltar, 'Encerramento desfeito'))
}

export async function excluirDoc(id: number, voltar: string) {
  const a = await exigirAdmin()
  const [d] = await db.delete(s.documentos).where(eq(s.documentos.id, id)).returning()
  if (d) { await apagarArquivos([d.pdfId]); await registrar('admin:' + a.id, 'excluiu', 'documento', id, { chave: d.chave }) }
  atualizar()
  redirect(comMsg(voltar, 'Documento excluído do sistema'))
}

export async function anexarPdfDoc(id: number, voltar: string, f: FormData) {
  const a = await exigirAdmin()
  const arq = f.get('pdf')
  if (!(arq instanceof File) || !arq.size) redirect(voltar)
  const r = await anexarPdf(arq.name, Buffer.from(await arq.arrayBuffer()), id, 'admin:' + a.id)
  atualizar()
  redirect((r.ok ? comMsg : comErro)(voltar, r.mensagem))
}

/** Usa a soma dos CT-e autorizados como frete da viagem. A soma é refeita aqui: o valor da tela pode estar velho. */
export async function usarFreteDosCte(viagemId: number, _valorNaTela: number, voltar: string) {
  const a = await exigirAdmin()
  const ctes = await db.select({ valor: s.documentos.valor }).from(s.documentos)
    .where(and(eq(s.documentos.viagemId, viagemId), eq(s.documentos.tipo, 'cte'), eq(s.documentos.situacao, 'autorizado')))
  const valor = ctes.reduce((t, c) => t + (c.valor ?? 0), 0)
  if (!valor) { atualizar(); redirect(comErro(voltar, 'Nenhum CT-e autorizado com valor nesta viagem; o frete não mudou.')) }
  const r = await db.update(s.viagens).set({ frete: valor }).where(eq(s.viagens.id, viagemId)).returning({ id: s.viagens.id })
  if (!r.length) redirect(comErro('/admin/viagens', 'Esta viagem foi excluída.'))
  await registrar('admin:' + a.id, 'ajustou frete pelo CT-e', 'viagem', viagemId, { frete: valor })
  atualizar()
  redirect(comMsg(voltar, `Frete atualizado para ${reais(valor)}, soma dos CT-e autorizados`))
}
