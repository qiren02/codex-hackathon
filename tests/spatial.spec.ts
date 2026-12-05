import { expect, test } from '@playwright/test'

test('3D floor follows supplied ranking and preserves manual selection', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.goto('/')
  await expect(page.locator('canvas')).toBeVisible()
  await expect(page.getByText('Simulated fixture')).toBeVisible()
  const floor = page.getByRole('region', { name: 'Restaurant floor' })
  await expect(floor).toHaveAttribute('data-focus', 'overview')
  await page.getByRole('button', { name: 'Follow priority' }).click()
  await expect(floor).toHaveAttribute('data-focus', 'table-2')
  await page.getByRole('button', { name: 'Check in party of four' }).click()
  await expect(floor).toHaveAttribute('data-focus', 'table-4')
  await expect(page.getByRole('region', { name: 'Ranked work' }).getByRole('listitem').first())
    .toContainText('Clear Table 04')
  await expect(page.getByRole('region', { name: 'Details' })).toContainText('No other four-seat table is ready.')
  await expect(page.getByRole('listitem')).toHaveCount(2)
  await page.getByRole('button', { name: /Clear Table 02/ }).click()
  await expect(floor).toHaveAttribute('data-focus', 'table-2')
  await page.getByRole('button', { name: 'Reset fixture' }).click()
  await expect(floor).toHaveAttribute('data-focus', 'overview')
  await expect(errors).toEqual([])
  await page.getByRole('button', { name: 'Follow priority' }).click()
  await page.getByRole('button', { name: 'Check in party of four' }).click()
  await page.screenshot({ path: 'test-results/priority-shift.png' })
})

test('floor remains usable when WebGL is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
      if (type.startsWith('webgl')) return null
      return Reflect.apply(getContext, this, [type, ...args])
    } as typeof getContext
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByText('2D floor view')).toBeVisible()
  await page.getByRole('button', { name: /Clear Table 04/ }).click()
  await expect(page.getByRole('button', { name: /Table 04, 4 seats/ })).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})
