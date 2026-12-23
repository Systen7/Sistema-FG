import 'server-only'
import { jsPDF } from 'jspdf'
import { autoTable } from 'jspdf-autotable'

export type Coluna = { titulo: string; dir?: boolean; larg?: number } // dir = alinhado à direita (números); larg em mm
export type Relatorio = { titulo: string; subtitulo: string; empresa: string; geradoEm: string; colunas: Coluna[]; linhas: string[][]; total?: string[]; vazio: string }

// A fonte padrão do PDF só tem os caracteres do português; o que estiver fora (setas, emojis) é trocado ou retirado.
export const paraPdf = (s: string) => s.normalize('NFC').replace(/→/g, '>').replace(/[−‐‑]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, '...')
  .replace(/[\u00a0\u202f\t]/g, ' ').replace(/[^\n\x20-\x7e\u00a1-\u00ff–—]/g, '')

/** Relatório em tabela, A4 deitado, com cabeçalho repetido, total e número de página. */
export function gerarPdf(r: Relatorio): ArrayBuffer {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true })
  const L = doc.internal.pageSize.getWidth(), A = doc.internal.pageSize.getHeight(), M = 10
  doc.setProperties({ title: paraPdf(`${r.titulo} - ${r.subtitulo}`), author: paraPdf(r.empresa) })
  doc.setLanguage('pt-BR')
  const corpo = r.linhas.map((l) => l.map(paraPdf))
  autoTable(doc, {
    head: [r.colunas.map((c) => paraPdf(c.titulo))], body: corpo.length ? corpo : [[{ content: paraPdf(r.vazio), colSpan: r.colunas.length, styles: { halign: 'center', textColor: 110 } }]],
    foot: r.total && corpo.length ? [r.total.map(paraPdf)] : undefined, showFoot: 'lastPage',
    margin: { top: 27, left: M, right: M, bottom: 14 }, theme: 'plain', rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: 8, cellPadding: { vertical: 1.6, horizontal: 1.5 }, textColor: 25, overflow: 'linebreak', valign: 'middle', lineColor: 215, lineWidth: { bottom: 0.1 } },
    headStyles: { fillColor: [20, 45, 105], textColor: 255, fontStyle: 'bold', valign: 'middle' },
    footStyles: { fillColor: [232, 238, 250], fontStyle: 'bold', textColor: 20 },
    alternateRowStyles: { fillColor: [247, 249, 253] },
    columnStyles: Object.fromEntries(r.colunas.map((c, i) => [i, { halign: c.dir ? 'right' : 'left', cellWidth: c.larg ?? 'auto' }])),
    didParseCell: (d) => { if (d.section !== 'body' && r.colunas[d.column.index]?.dir) d.cell.styles.halign = 'right' },
  })
  const n = doc.getNumberOfPages()
  for (let i = 1; i <= n; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'bold').setFontSize(15).setTextColor(20, 45, 105).text(paraPdf(r.titulo), M, 14)
    doc.setFont('helvetica', 'normal').setFontSize(9.5).setTextColor(90).text(paraPdf(r.subtitulo), M, 20.5)
    doc.setFont('helvetica', 'bold').setTextColor(40).text(paraPdf(r.empresa), L - M, 14, { align: 'right' })
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(110).text(paraPdf(`Gerado em ${r.geradoEm}`), L - M, 20.5, { align: 'right' })
    doc.text(paraPdf(`Página ${i} de ${n}`), L - M, A - 6, { align: 'right' })
  }
  return doc.output('arraybuffer')
}
