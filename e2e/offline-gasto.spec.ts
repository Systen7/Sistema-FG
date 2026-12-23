import { test, expect } from '@playwright/test'
import { execSync } from 'node:child_process'

test.beforeAll(() => { execSync('npx tsx scripts/seed.ts --limpar', { stdio: 'inherit' }) })

// "Lançar gasto" precisa funcionar sem sinal mesmo que o motorista nunca tenha aberto essa tela com internet.
test('lança o primeiro gasto sem sinal e envia quando a internet volta', async ({ browser }) => {
  test.skip(!process.env.PROD, 'rode com PROD=1 contra "next start"')
  const ctx = await browser.newContext()
  const p = await ctx.newPage()
  await p.goto('/entrar')
  await p.fill('input[type=tel]', '66900000003')
  await p.getByRole('button', { name: 'Continuar' }).click()
  for (const d of '3333') await p.getByRole('button', { name: d, exact: true }).click()
  await p.waitForURL('**/m')
  await expect.poll(() => p.evaluate(() => localStorage.getItem('fg:paginas'))).toBeTruthy() // páginas guardadas
  await ctx.setOffline(true)
  await p.goto('/m/gasto')
  await p.getByRole('button', { name: 'Pedágio' }).click()
  await p.getByLabel('Valor em reais').pressSequentially('7777')
  await p.getByRole('button', { name: 'Enviar gasto' }).click()
  await expect(p.getByText('Guardado no celular')).toBeVisible()
  const enviado = p.waitForResponse((r) => r.url().includes('/api/m/despesas') && r.ok(), { timeout: 40_000 })
  await ctx.setOffline(false)
  await enviado
  await p.getByRole('link', { name: 'Voltar para a viagem' }).click()
  await expect(p.getByText('R$ 77,77')).toHaveCount(1, { timeout: 40_000 })
})
