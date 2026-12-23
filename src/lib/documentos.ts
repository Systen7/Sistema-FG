import 'server-only'
import { and, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { db, schema as s } from '@/db'
import { lerXmlFiscal, chaveValida, ehEvento, impedeEncerrar, placasEquivalentes, reimportar, type DocLido } from './fiscal'
import { apagarArquivos, guardarArquivo } from './armazenamento'
import { dataDe, somaDias } from './datas'
import { registrar } from './audit'

export const MAX_XML = 1024 * 1024
export const MAX_PDF = 3 * 1024 * 1024
export type ResultadoArquivo = { arquivo: string; ok: boolean; mensagem: string }
const nomeDoc = (d: { tipo: string; numero: number }) => `${d.tipo === 'cte' ? 'CT-e' : 'MDF-e'} nº ${d.numero}`

/** Procura a viagem de um MDF-e pela placa do cavalo e pela data de emissão (até 1 dia antes/depois). */
async function viagemDoMdfe(placa: string | null, emitidoEm: Date): Promise<number | null> {
  if (!placa) return null
  const cs = await db.select().from(s.caminhoes).where(inArray(s.caminhoes.placa, placasEquivalentes(placa)))
  const c = cs.find((x) => x.placa === placa) ?? cs[0]
  if (!c) return null
  const dia = dataDe(emitidoEm)
  const vs = await db.select().from(s.viagens).where(and(
    eq(s.viagens.caminhaoId, c.id), lte(s.viagens.inicio, somaDias(dia, 1)),
    or(isNull(s.viagens.fim), gte(s.viagens.fim, somaDias(dia, -1))),
  ))
  if (!vs.length) return null
  // a viagem que começou mais perto da emissão
  vs.sort((a, b) => Math.abs(Date.parse(a.inicio) - Date.parse(dia)) - Math.abs(Date.parse(b.inicio) - Date.parse(dia)))
  return vs[0].id
}

/** Descobre a viagem de um documento novo sem viagem definida. */
async function viagemAutomatica(d: DocLido): Promise<number | null> {
  if (d.tipo === 'mdfe') {
    // 1º: algum CT-e deste MDF-e já está numa viagem; 2º: placa + data
    if (d.chavesCte.length) {
      const [c] = await db.select({ v: s.documentos.viagemId }).from(s.documentos)
        .where(and(inArray(s.documentos.chave, d.chavesCte), sql`${s.documentos.viagemId} is not null`))
      if (c?.v) return c.v
    }
    return viagemDoMdfe(d.placa, d.emitidoEm)
  }
  // CT-e: pelo MDF-e (não cancelado) que já o cita
  const [m] = await db.select({ v: s.documentos.viagemId }).from(s.documentos)
    .where(and(eq(s.documentos.tipo, 'mdfe'), ne(s.documentos.situacao, 'cancelado'), sql`${s.documentos.chavesCte} @> ${JSON.stringify([d.chave])}::jsonb`, sql`${s.documentos.viagemId} is not null`))
  return m?.v ?? null
}

/** Liga um documento a uma viagem; se for MDF-e, leva junto os CT-e dele que ainda estão sem viagem.
 *  Os CT-e que já estão em outra viagem não são mexidos: voltam em `ctesEmOutra` para avisar o usuário. */
export async function ligarDocumento(id: number, viagemId: number | null) {
  const [d] = await db.update(s.documentos).set({ viagemId }).where(eq(s.documentos.id, id)).returning()
  let ctesEmOutra: { numero: number; viagemId: number | null }[] = []
  if (d && viagemId && d.tipo === 'mdfe' && d.chavesCte?.length) {
    await db.update(s.documentos).set({ viagemId }).where(and(inArray(s.documentos.chave, d.chavesCte), isNull(s.documentos.viagemId)))
    ctesEmOutra = await db.select({ numero: s.documentos.numero, viagemId: s.documentos.viagemId }).from(s.documentos)
      .where(and(inArray(s.documentos.chave, d.chavesCte), ne(s.documentos.viagemId, viagemId)))
  }
  return { doc: d, ctesEmOutra }
}
export const avisoCtes = (cs: { numero: number; viagemId: number | null }[]) =>
  cs.length ? ` Atenção: ${cs.map((c) => `o CT-e nº ${c.numero} continua na viagem ${c.viagemId}`).join('; ')}.` : ''

async function importarXml(nome: string, xml: string, alvo: number | null, autor: string): Promise<ResultadoArquivo> {
  const r = lerXmlFiscal(xml)
  if (r.tipo === 'erro') return { arquivo: nome, ok: false, mensagem: r.erro }
  if (r.tipo === 'evento') {
    const [d] = await db.select().from(s.documentos).where(eq(s.documentos.chave, r.chave))
    const qual = r.doc === 'cte' ? 'CT-e' : 'MDF-e'
    if (!d) return { arquivo: nome, ok: false, mensagem: `Evento de ${r.evento} de um ${qual} que ainda não está no sistema. Importe primeiro o XML do ${qual}.` }
    if (r.retorno === 'sem_retorno') return {
      arquivo: nome, ok: false,
      mensagem: `Este arquivo é só o pedido de ${r.evento} do ${nomeDoc(d)}, sem a confirmação da SEFAZ; nada mudou. Importe o XML do evento processado ("procEvento") do seu emissor${r.evento === 'encerramento' ? ' ou, se já encerrou lá, use o botão "Encerrado"' : ''}.`,
    }
    if (r.retorno === 'rejeitado') return { arquivo: nome, ok: false, mensagem: `O evento de ${r.evento} do ${nomeDoc(d)} foi rejeitado pela SEFAZ; nada mudou.` }
    const impede = r.evento === 'encerramento' ? impedeEncerrar(d) : null
    if (impede) return { arquivo: nome, ok: false, mensagem: `Evento do ${nomeDoc(d)} ignorado. ${impede}` }
    await db.update(s.documentos).set(r.evento === 'encerramento' ? { situacao: 'encerrado', encerradoEm: r.em } : { situacao: 'cancelado', encerradoEm: null }).where(eq(s.documentos.id, d.id))
    await registrar(autor, r.evento === 'encerramento' ? 'registrou encerramento' : 'registrou cancelamento', 'documento', d.id, { chave: d.chave })
    return { arquivo: nome, ok: true, mensagem: `${nomeDoc(d)} marcado como ${r.evento === 'encerramento' ? 'encerrado' : 'cancelado'}.` }
  }
  const { tipo: _t, ...dados } = r
  const [existente] = await db.select().from(s.documentos).where(eq(s.documentos.chave, r.chave))
  const viagemId = alvo ?? existente?.viagemId ?? (await viagemAutomatica(r))
  const fusao = existente ? reimportar(existente.situacao, r.situacao) : { manterAtual: false, situacao: r.situacao }
  // XML pior que o guardado (sem protocolo): mantém tudo e só trata a viagem.
  const valores = fusao.manterAtual ? { viagemId } : { ...dados, tipo: r.tipo, situacao: fusao.situacao, protocolo: r.protocolo ?? existente?.protocolo ?? null, xml, viagemId }
  let id: number
  if (existente) { await db.update(s.documentos).set(valores).where(eq(s.documentos.id, existente.id)); id = existente.id }
  else id = (await db.insert(s.documentos).values({ ...dados, tipo: r.tipo, xml, viagemId }).returning({ id: s.documentos.id }))[0].id
  const lig = viagemId ? await ligarDocumento(id, viagemId) : null
  const antes = existente?.viagemId && existente.viagemId !== viagemId ? existente.viagemId : null
  await registrar(autor, existente ? 'reimportou' : 'importou', 'documento', id, { chave: r.chave, viagemId, ...(antes ? { viagemAnterior: antes } : {}) })
  const onde = antes ? `movido da viagem ${antes} para a viagem ${viagemId}` : viagemId ? `ligado à viagem ${viagemId}` : 'sem viagem: ligue manualmente'
  const aviso = fusao.manterAtual ? ' Este XML não tem protocolo; mantive o que já estava no sistema, com a situação atual.' : r.situacao === 'sem_protocolo' ? ' Atenção: o XML não tem protocolo de autorização (use o arquivo "proc" do emissor).' : r.situacao === 'cancelado' ? ' Documento cancelado.' : ''
  return { arquivo: nome, ok: true, mensagem: `${nomeDoc({ tipo: r.tipo, numero: r.numero })} ${fusao.manterAtual ? 'já estava no sistema' : existente ? 'atualizado' : 'importado'}, ${onde}.${aviso}${avisoCtes(lig?.ctesEmOutra ?? [])}` }
}

/** Anexa o PDF (DACTE/DAMDFE). Acha o documento pela chave escrita no nome do arquivo ou pelo id informado. */
export async function anexarPdf(nome: string, dados: Buffer, docId: number | null, autor: string): Promise<ResultadoArquivo> {
  if (dados.subarray(0, 4).toString() !== '%PDF') return { arquivo: nome, ok: false, mensagem: 'O arquivo não é um PDF.' }
  if (dados.length > MAX_PDF) return { arquivo: nome, ok: false, mensagem: 'PDF maior que 3 MB.' }
  let d: typeof s.documentos.$inferSelect | undefined
  if (docId) [d] = await db.select().from(s.documentos).where(eq(s.documentos.id, docId))
  else {
    const chave = (nome.match(/\d{44}/g) ?? []).find(chaveValida)
    if (chave) [d] = await db.select().from(s.documentos).where(eq(s.documentos.chave, chave))
    if (!chave) return { arquivo: nome, ok: false, mensagem: 'Não achei a chave de acesso no nome do arquivo. Use o botão "PDF" na linha do documento.' }
  }
  if (!d) return { arquivo: nome, ok: false, mensagem: 'Importe primeiro o XML deste documento; depois o PDF.' }
  const docAlvo = d.id
  const pdfId = await guardarArquivo(dados, 'application/pdf', 'documentos')
  let antigo: { pdfId: string | null } | undefined
  try {
    // trava a linha: dois envios ao mesmo tempo não deixam um PDF perdido
    antigo = await db.transaction(async (tx) => {
      const [a] = await tx.select({ pdfId: s.documentos.pdfId }).from(s.documentos).where(eq(s.documentos.id, docAlvo)).for('update')
      if (a) await tx.update(s.documentos).set({ pdfId }).where(eq(s.documentos.id, docAlvo))
      return a
    })
  } catch (e) {
    await apagarArquivos([pdfId]).catch((x) => console.error('Falha ao apagar PDF não usado', x))
    throw e
  }
  if (!antigo) {
    await apagarArquivos([pdfId])
    return { arquivo: nome, ok: false, mensagem: 'O documento foi excluído do sistema. Importe o XML de novo antes do PDF.' }
  }
  if (antigo.pdfId) await apagarArquivos([antigo.pdfId]).catch((x) => console.error('Falha ao apagar o PDF antigo', x))
  await registrar(autor, 'anexou PDF', 'documento', d.id)
  return { arquivo: nome, ok: true, mensagem: `PDF anexado ao ${nomeDoc(d)}.` }
}

/** Processa vários arquivos: documentos, depois eventos, depois PDF, para os dois últimos acharem o documento recém-importado. */
export async function importarArquivos(arquivos: File[], alvo: number | null, autor: string): Promise<ResultadoArquivo[]> {
  const out: ResultadoArquivo[] = []
  const itens = await Promise.all(arquivos.map(async (f) => {
    const pdf = /\.pdf$/i.test(f.name) || f.type === 'application/pdf'
    return { f, peso: pdf ? 2 : f.size <= MAX_XML && ehEvento(await f.text()) ? 1 : 0 }
  }))
  for (const { f } of itens.sort((a, b) => a.peso - b.peso)) {
    try {
      if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') out.push(await anexarPdf(f.name, Buffer.from(await f.arrayBuffer()), null, autor))
      else if (/\.xml$/i.test(f.name) || /xml/.test(f.type)) {
        if (f.size > MAX_XML) { out.push({ arquivo: f.name, ok: false, mensagem: 'XML maior que 1 MB; não parece um CT-e ou MDF-e.' }); continue }
        out.push(await importarXml(f.name, await f.text(), alvo, autor))
      } else out.push({ arquivo: f.name, ok: false, mensagem: 'Envie arquivos .xml (CT-e, MDF-e ou eventos) ou .pdf (DACTE/DAMDFE).' })
    } catch (e) {
      console.error('Falha ao importar', f.name, e)
      out.push({ arquivo: f.name, ok: false, mensagem: 'Erro inesperado ao processar este arquivo.' })
    }
  }
  return out
}

/** Documentos de uma ou várias viagens. */
export const documentosDasViagens = (ids: number[]) =>
  ids.length ? db.select().from(s.documentos).where(inArray(s.documentos.viagemId, ids)).orderBy(s.documentos.tipo, s.documentos.emitidoEm) : Promise.resolve([])
