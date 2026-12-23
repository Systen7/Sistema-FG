// Contas digitadas nos campos de dinheiro: "1500+200-50" vira 1650,00. Aceita + − × ÷, parênteses e porcentagem.
import { lerNumero } from './format'

const LIMITE = 1_000_000_000 // centavos (R$ 10 milhões)

/** Resolve a conta e devolve centavos; null se estiver incompleta ou inválida. Porcentagem segue a calculadora: 1000-10% = 900. */
export function resolverConta(texto: string): number | null {
  const t = texto.replace(/R\$|\s/g, '').replace(/[−–]/g, '-').replace(/[×xX]/g, '*').replace(/[÷:]/g, '/')
  if (!t || t.length > 120 || !/^[\d.,+\-*/()%]+$/.test(t)) return null
  let i = 0
  const falha = () => { throw new Error('conta inválida') }
  const fator = (): { v: number; pct: boolean } => {
    let v: number
    if (t[i] === '-') { i++; const f = fator(); return { v: -f.v, pct: f.pct } }
    if (t[i] === '(') { i++; v = soma(); if (t[i++] !== ')') falha() }
    else {
      const m = /^[\d.,]+/.exec(t.slice(i))
      if (!m || !/^(\d{1,3}(\.\d{3})+|\d+)?(,\d+)?$|^\d+\.\d+$/.test(m[0])) falha()
      const n = lerNumero(m![0])
      if (n === null) falha()
      v = n!; i += m![0].length
    }
    if (t[i] === '%') { i++; return { v: v / 100, pct: true } }
    return { v, pct: false }
  }
  const termo = (): { v: number; pct: boolean } => {
    let a = fator()
    while (t[i] === '*' || t[i] === '/') {
      const op = t[i++], b = fator()
      if (op === '/' && b.v === 0) falha()
      a = { v: op === '*' ? a.v * b.v : a.v / b.v, pct: false }
    }
    return a
  }
  const soma = (): number => {
    let a = termo().v
    while (t[i] === '+' || t[i] === '-') {
      const op = t[i++], b = termo(), v = b.pct ? a * b.v : b.v
      a = op === '+' ? a + v : a - v
    }
    return a
  }
  try {
    const v = soma()
    if (i !== t.length || !Number.isFinite(v)) return null
    const c = Math.round(Number((v * 100).toFixed(4)))
    return Math.abs(c) > LIMITE ? null : c || 0
  } catch { return null }
}

/** Centavos -> "1.234,56", como aparece no campo. */
export const textoValor = (c: number) => (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
