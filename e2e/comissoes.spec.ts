import { test, expect } from '@playwright/test'
import { execSync } from 'node:child_process'

test.beforeAll(() => { execSync('npx tsx scripts/seed.ts --limpar', { stdio: 'inherit' }) })

test('edita comissão, adiantamento e valores avulsos, e o acerto acompanha', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage()
  await p.goto('/entrar')
  await p.getByRole('button', { name: 'Escritório' }).click()
  await p.fill('input[name=usuario]', 'admin')
  await p.fill('input[name=senha]', 'fg2026')
  await p.getByRole('button', { name: 'Entrar' }).click()
  await p.waitForURL('**/admin')
  await p.goto('/admin/comissoes')
  // mês mais antigo: só tem viagens encerradas
  const mes = await p.locator('select[name=mes] option').last().getAttribute('value')
  await p.goto(`/admin/comissoes?mes=${mes}`)
  const saldo = async () => { const t = await p.getByTestId('saldo').innerText(); return Number(t.replace(/[^\d,]/g, '').replace(',', '.')) }
  const antes = await saldo()
  const v = p.locator('[data-testid^=viagem-]').first()
  const com = v.locator('input[aria-label$="em reais"]')
  const era = Number((await com.inputValue()).replace(/\./g, '').replace(',', '.'))
  await com.fill(`${era}+1000-50`)
  await expect(v.getByText(/^= R\$/)).toBeVisible()
  await com.press('Enter')
  await p.getByRole('button', { name: 'Acréscimo', exact: true }).click()
  await p.getByRole('button', { name: 'Salvar' }).click()
  await expect(p.getByText(/Complete os campos/)).toBeVisible() // lançamento vazio não passa
  await p.getByLabel('Descrição do lançamento').fill('Prêmio')
  await p.getByLabel('Valor do lançamento', { exact: true }).fill('100+10%')
  await p.getByRole('button', { name: 'Salvar' }).click()
  await expect(p.getByText('Tudo salvo')).toBeVisible()
  await p.reload()
  expect(await saldo()).toBeCloseTo(antes + 950 + 110, 2)
  const url = p.url(), txt = await p.getByTestId('saldo').innerText()

  // acerto mostra o mesmo saldo; pago, a edição trava; reaberto, destrava
  await p.goto(`/admin/acerto?mes=${mes}`)
  const l = p.getByRole('row').filter({ hasText: txt }).first()
  await l.getByRole('button', { name: 'Marcar como pago' }).click()
  await expect(p.getByText(/Pago em/).first()).toBeVisible()
  await p.goto(url)
  await expect(p.getByText(/valores estão travados/)).toBeVisible()
  await expect(p.locator('input[aria-label$="em reais"]').first()).toBeDisabled()
  await p.getByRole('button', { name: 'Reabrir para editar' }).click()
  await expect(p.locator('input[aria-label$="em reais"]').first()).toBeEnabled()

  // tirar o valor fixo volta ao percentual
  await v.getByRole('button', { name: /voltar para/ }).click()
  await p.getByRole('button', { name: /^Apagar lançamento/ }).click()
  await p.getByRole('button', { name: 'Salvar' }).click()
  await expect(p.getByText('Tudo salvo')).toBeVisible()
  await p.reload()
  expect(await saldo()).toBeCloseTo(antes, 2)

  // formulário da viagem aberto antes não desfaz o que foi salvo na aba
  const id = (await v.getAttribute('data-testid'))!.replace('viagem-', '')
  const velho = await p.context().newPage()
  await velho.goto(`/admin/viagens/${id}?editar=1`)
  await com.fill('1234')
  await com.press('Enter')
  await p.getByRole('button', { name: 'Salvar' }).click()
  await expect(p.getByText('Tudo salvo')).toBeVisible()
  await velho.fill('input[name=carga]', 'Carga corrigida')
  await velho.getByRole('button', { name: 'Salvar' }).click()
  await expect(velho.getByText('Carga corrigida').first()).toBeVisible()
  await p.reload()
  await expect(com).toHaveValue('1.234,00')

  // duas pessoas no mesmo valor avulso: a segunda é avisada, não sobrescreve
  await p.getByRole('button', { name: 'Desconto', exact: true }).click()
  await p.getByLabel('Descrição do lançamento').fill('Multa')
  await p.getByLabel('Valor do lançamento', { exact: true }).fill('10')
  await p.getByRole('button', { name: 'Salvar' }).click()
  await expect(p.getByText('Tudo salvo')).toBeVisible()
  await velho.goto(p.url())
  await p.getByLabel('Valor do lançamento', { exact: true }).fill('500')
  await p.getByRole('button', { name: 'Salvar' }).click()
  await expect(p.getByText('Tudo salvo')).toBeVisible()
  await velho.getByLabel('Descrição do lançamento').fill('Multa de trânsito')
  await velho.getByRole('button', { name: 'Salvar' }).click()
  await expect(velho.getByText(/alterado por outra pessoa/)).toBeVisible()
})
