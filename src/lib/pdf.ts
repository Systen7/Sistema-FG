import 'server-only'
import { jsPDF } from 'jspdf'
import { autoTable, type UserOptions } from 'jspdf-autotable'

export type Coluna = { titulo: string; dir?: boolean; larg?: number } // dir = alinhado à direita (números); larg em mm
export type Relatorio = { titulo: string; subtitulo: string; empresa: string; geradoEm: string; colunas: Coluna[]; linhas: string[][]; total?: string[]; vazio: string }

// A fonte padrão do PDF só tem os caracteres do português; o que estiver fora (setas, emojis) é trocado ou retirado.
export const paraPdf = (s: string) => s.normalize('NFC').replace(/→/g, '>').replace(/[−‐‑]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, '...')
  .replace(/[\u00a0\u202f\t]/g, ' ').replace(/[^\n\x20-\x7e\u00a1-\u00ff–—]/g, '')

const ESTILO = {
  theme: 'plain', rowPageBreak: 'avoid',
  styles: { font: 'helvetica', fontSize: 8, cellPadding: { vertical: 1.6, horizontal: 1.5 }, textColor: 25, overflow: 'linebreak', valign: 'middle', lineColor: 215, lineWidth: { bottom: 0.1 } },
  headStyles: { fillColor: [20, 45, 105], textColor: 255, fontStyle: 'bold', valign: 'middle' },
  footStyles: { fillColor: [232, 238, 250], fontStyle: 'bold', textColor: 20 },
  alternateRowStyles: { fillColor: [247, 249, 253] },
} satisfies UserOptions

/** Título, empresa, data e número de página em todas as páginas. */
function cabecalhos(doc: jsPDF, empresa: string, geradoEm: string, texto: (pagina: number) => { titulo: string; subtitulo: string }) {
  const L = doc.internal.pageSize.getWidth(), A = doc.internal.pageSize.getHeight(), M = 10, n = doc.getNumberOfPages()
  for (let i = 1; i <= n; i++) {
    const t = texto(i)
    doc.setPage(i)
    doc.setFont('helvetica', 'bold').setFontSize(15).setTextColor(20, 45, 105).text(paraPdf(t.titulo), M, 14)
    doc.setFont('helvetica', 'normal').setFontSize(9.5).setTextColor(90).text(paraPdf(t.subtitulo), M, 20.5)
    doc.setFont('helvetica', 'bold').setTextColor(40).text(paraPdf(empresa), L - M, 14, { align: 'right' })
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(110).text(paraPdf(`Gerado em ${geradoEm}`), L - M, 20.5, { align: 'right' })
    doc.text(paraPdf(`Página ${i} de ${n}`), L - M, A - 6, { align: 'right' })
  }
}

/** Relatório em tabela, A4 deitado, com cabeçalho repetido, total e número de página. */
export function gerarPdf(r: Relatorio): ArrayBuffer {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true })
  const M = 10
  doc.setProperties({ title: paraPdf(`${r.titulo} - ${r.subtitulo}`), author: paraPdf(r.empresa) })
  doc.setLanguage('pt-BR')
  const corpo = r.linhas.map((l) => l.map(paraPdf))
  autoTable(doc, {
    head: [r.colunas.map((c) => paraPdf(c.titulo))], body: corpo.length ? corpo : [[{ content: paraPdf(r.vazio), colSpan: r.colunas.length, styles: { halign: 'center', textColor: 110 } }]],
    foot: r.total && corpo.length ? [r.total.map(paraPdf)] : undefined, showFoot: 'lastPage',
    margin: { top: 27, left: M, right: M, bottom: 14 }, ...ESTILO,
    columnStyles: Object.fromEntries(r.colunas.map((c, i) => [i, { halign: c.dir ? 'right' : 'left', cellWidth: c.larg ?? 'auto' }])),
    didParseCell: (d) => { if (d.section !== 'body' && r.colunas[d.column.index]?.dir) d.cell.styles.halign = 'right' },
  })
  cabecalhos(doc, r.empresa, r.geradoEm, () => r)
  return doc.output('arraybuffer')
}

export type ExtratoMotorista = { nome: string; situacao: string; viagens: string[][]; totalViagens: string[]; avulsos: string[][]; resumo: [string, string][]; saldo: [string, string] }

/** Comissões e adiantamentos: A4 em pé, cada motorista começa numa página nova. */
export function gerarPdfComissoes(r: { mes: string; empresa: string; geradoEm: string; motoristas: ExtratoMotorista[] }): ArrayBuffer {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true }), M = 10, margin = { top: 27, left: M, right: M, bottom: 14 }
  const titulo = 'Comissões e adiantamentos', dono: ExtratoMotorista[] = [] // dono[página] = motorista daquela página
  doc.setProperties({ title: paraPdf(`${titulo} - ${r.mes}`), author: paraPdf(r.empresa) })
  doc.setLanguage('pt-BR')
  const fim = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
  const dir = { halign: 'right' as const }
  const alinhar = (de: number): UserOptions['didParseCell'] => (d) => { if (d.section !== 'body' && d.column.index >= de) d.cell.styles.halign = 'right' }
  if (!r.motoristas.length) doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(90).text('Nenhuma viagem ou valor avulso neste mês.', M, 34)
  r.motoristas.forEach((m, i) => {
    if (i) doc.addPage()
    const primeira = doc.getNumberOfPages()
    autoTable(doc, {
      ...ESTILO, margin, startY: 27, showFoot: 'lastPage',
      head: [['Viagem', 'Saída e chegada', 'Frete (R$)', 'Comissão (R$)', 'Reembolso (R$)', 'Adiant. (R$)', 'Fica (R$)'].map(paraPdf)],
      body: m.viagens.length ? m.viagens.map((l) => l.map(paraPdf)) : [[{ content: 'Nenhuma viagem começou neste mês.', colSpan: 7, styles: { textColor: 110 } }]],
      foot: m.viagens.length ? [m.totalViagens.map(paraPdf)] : undefined,
      columnStyles: { 1: { cellWidth: 22 }, 2: { ...dir, cellWidth: 23 }, 3: { ...dir, cellWidth: 24 }, 4: { ...dir, cellWidth: 23 }, 5: { ...dir, cellWidth: 22 }, 6: { ...dir, cellWidth: 22 } }, didParseCell: alinhar(2),
    })
    if (m.avulsos.length) autoTable(doc, {
      ...ESTILO, margin, startY: fim() + 7, head: [['Valores avulsos', 'Descrição', 'Valor (R$)']], body: m.avulsos.map((l) => l.map(paraPdf)),
      columnStyles: { 0: { cellWidth: 45 }, 2: { ...dir, cellWidth: 30 } }, didParseCell: alinhar(2),
    })
    // O quadro do saldo fica sempre inteiro na mesma página.
    autoTable(doc, {
      ...ESTILO, margin: { ...margin, left: 110 }, startY: fim() + 7, pageBreak: 'avoid', alternateRowStyles: {},
      body: m.resumo.map((l) => l.map(paraPdf)), foot: [m.saldo.map(paraPdf)], footStyles: { ...ESTILO.footStyles, fontSize: 11 },
      columnStyles: { 1: { ...dir, cellWidth: 38 } }, didParseCell: alinhar(1),
    })
    for (let p = primeira; p <= doc.getNumberOfPages(); p++) dono[p] = m
  })
  cabecalhos(doc, r.empresa, r.geradoEm, (p) => ({ titulo, subtitulo: [dono[p]?.nome, r.mes, dono[p]?.situacao].filter(Boolean).join(' · ') }))
  return doc.output('arraybuffer')
}
