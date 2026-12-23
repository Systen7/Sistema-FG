import { describe, it, expect } from 'vitest'
import { chaveValida, ehEvento, formatarChave, impedeEncerrar, impedeReabrir, lerXmlFiscal, nomeCidade, placasEquivalentes, reimportar, textoCarga } from '@/lib/fiscal'
import { chave, CTE, MDFE, ENCERRAMENTO } from './xml-exemplos'

describe('chave de acesso', () => {
  it('confere o dígito verificador', () => {
    const c = chave('57', 1234)
    expect(chaveValida(c)).toBe(true)
    expect(chaveValida(c.slice(0, 43) + ((Number(c[43]) + 1) % 10))).toBe(false)
    expect(chaveValida('123')).toBe(false)
    expect(formatarChave('12345678')).toBe('1234 5678')
  })
})

describe('leitura do XML', () => {
  it('lê CT-e autorizado com rota, carga em kg, valor e protocolo', () => {
    const c = chave('57', 1234)
    const r = lerXmlFiscal(CTE(c))
    expect(r.tipo).toBe('cte')
    if (r.tipo !== 'cte') return
    expect(r).toMatchObject({
      chave: c, numero: 1234, serie: 1, situacao: 'autorizado', protocolo: '151260000012345', origem: 'RONDONOPOLIS/MT', destino: 'SANTOS/SP',
      remetente: 'AGRO SOJA SA', destinatario: 'TERMINAL PORTUARIO SANTOS', produto: 'SOJA EM GRAOS', pesoKg: 37000, valor: 1_380_000,
    })
    expect(r.emitidoEm.toISOString()).toBe('2026-10-10T12:15:00.000Z')
  })
  it('lê MDF-e com placa sem traço, peso em toneladas e CT-e vinculados', () => {
    const c = chave('58', 77), cte = chave('57', 1234)
    const r = lerXmlFiscal(MDFE(c, cte))
    expect(r.tipo).toBe('mdfe')
    if (r.tipo !== 'mdfe') return
    expect(r).toMatchObject({ numero: 77, placa: 'RKT4E21', pesoKg: 37000, valor: 9_800_000, chavesCte: [cte], origem: 'RONDONOPOLIS/MT', destino: 'SANTOS/SP', situacao: 'autorizado' })
  })
  it('reconhece o evento de encerramento do MDF-e', () => {
    const c = chave('58', 77)
    expect(lerXmlFiscal(ENCERRAMENTO(c))).toMatchObject({ tipo: 'evento', doc: 'mdfe', chave: c, evento: 'encerramento', retorno: 'aceito' })
  })
  it('só aceita o evento confirmado pela SEFAZ', () => {
    const c = chave('58', 77), e = ENCERRAMENTO(c)
    expect(lerXmlFiscal(e.replace(/<retEvento[\s\S]*<\/retEventoMDFe>/, ''))).toMatchObject({ tipo: 'evento', retorno: 'sem_retorno' })
    expect(lerXmlFiscal(e.replace('>135<', '>609<'))).toMatchObject({ retorno: 'rejeitado' })
    expect(lerXmlFiscal(e.replace('>135<', '>136<'))).toMatchObject({ retorno: 'aceito' })
    expect(lerXmlFiscal(e.replace('2026-10-13T17:30:00-03:00', 'xx'))).toMatchObject({ tipo: 'erro', erro: expect.stringContaining('data') })
    expect(ehEvento(e)).toBe(true)
    expect(ehEvento(MDFE(c, chave('57', 1)))).toBe(false)
  })
  it('recusa número, série, data ou valor ilegíveis com mensagem clara', () => {
    const x = CTE(chave('57', 1234))
    const erro = (de: string | RegExp, para: string) => { const r = lerXmlFiscal(x.replace(de, para)); return r.tipo === 'erro' ? r.erro : null }
    expect(erro(/<dhEmi>.*?<\/dhEmi>/, '')).toContain('data de emissão')
    expect(erro('<nCT>1234', '<nCT>abc')).toContain('número')
    expect(erro('<nCT>1234</nCT>', '')).toContain('número')
    expect(erro('<serie>1<', '<serie>x<')).toContain('série')
    expect(erro('<vTPrest>13800.00', '<vTPrest>99999999999.00')).toContain('valor')
    expect(lerXmlFiscal(x.replace(/<vTPrest>.*?<\/vTPrest>/, ''))).toMatchObject({ tipo: 'cte', valor: null })
  })
  it('dá mensagem clara para NF-e, XML quebrado e chave errada', () => {
    expect(lerXmlFiscal('<nfeProc><NFe/></nfeProc>')).toMatchObject({ tipo: 'erro', erro: expect.stringContaining('NF-e') })
    expect(lerXmlFiscal('isto não é xml')).toMatchObject({ tipo: 'erro' })
    expect(lerXmlFiscal(CTE('1'.repeat(44)))).toMatchObject({ tipo: 'erro', erro: expect.stringContaining('inválida') })
  })
})

describe('situação do documento', () => {
  it('reimportar nunca rebaixa a situação', () => {
    for (const st of ['autorizado', 'encerrado', 'cancelado'] as const) {
      expect(reimportar(st, 'sem_protocolo')).toEqual({ manterAtual: true, situacao: st })
      expect(reimportar(st, 'autorizado')).toEqual({ manterAtual: false, situacao: st })
      expect(reimportar(st, 'cancelado').situacao).toBe('cancelado')
    }
    expect(reimportar('sem_protocolo', 'autorizado')).toEqual({ manterAtual: false, situacao: 'autorizado' })
  })
  it('valida encerrar e reabrir', () => {
    expect(impedeEncerrar({ tipo: 'mdfe', situacao: 'autorizado' })).toBeNull()
    expect(impedeEncerrar({ tipo: 'mdfe', situacao: 'cancelado' })).toContain('cancelado')
    expect(impedeEncerrar({ tipo: 'cte', situacao: 'autorizado' })).toContain('CT-e')
    expect(impedeReabrir({ tipo: 'mdfe', situacao: 'encerrado' })).toBeNull()
    expect(impedeReabrir({ tipo: 'mdfe', situacao: 'cancelado' })).toContain('cancelado')
    expect(impedeReabrir({ tipo: 'mdfe', situacao: 'autorizado' })).toContain('não está encerrado')
  })
  it('reconhece a placa antiga e a Mercosul do mesmo veículo', () => {
    expect(placasEquivalentes('ABC1234')).toEqual(['ABC1234', 'ABC1C34'])
    expect(placasEquivalentes('ABC1C34')).toEqual(['ABC1C34', 'ABC1234'])
    expect(placasEquivalentes('ABC1Z34')).toEqual(['ABC1Z34'])
  })
})

describe('texto para a viagem', () => {
  it('usa a grafia com acento já cadastrada, ou capitaliza', () => {
    expect(nomeCidade('RONDONOPOLIS/MT', ['Rondonópolis/MT'])).toBe('Rondonópolis/MT')
    expect(nomeCidade('SAO JOSE DO RIO PRETO/SP')).toBe('Sao Jose do Rio Preto/SP')
    expect(textoCarga('SOJA EM GRAOS', 37000)).toBe('Soja em graos 37 t')
    expect(textoCarga(null, 8500)).toBe('Carga 8,5 t')
  })
})
