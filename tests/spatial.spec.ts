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
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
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
  await expect(page.getByRole('button', { name: /Table 04, 4 seats/ })).toContainText('Selected')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(errors).toEqual([])
})

test('sample answers and both recorded clips stay labeled and independent of Twin state', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Question' }).fill('Why is this table first?')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Ask the agent' }).getByRole('status'))
    .toContainText(/Fixture answer.*Clear Table 02/)
  await page.getByRole('textbox', { name: 'Question' }).fill('Forecast sales')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Ask the agent' }).getByRole('status'))
    .toContainText('can answer sample questions')

  await page.getByRole('button', { name: 'Live Feed' }).click()
  await expect(page.getByText('Sample replay', { exact: true })).toBeVisible()
  const video = page.locator('video')
  for (const option of ['0', '1']) {
    await page.getByLabel('Clip').selectOption(option)
    await video.evaluate(async element => {
      const player = element as HTMLVideoElement
      player.muted = true
      await player.play()
    })
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
  }
  await page.getByRole('button', { name: 'Owner Report' }).click()
  const snapshot = page.getByRole('region', { name: 'Current floor snapshot' })
  await expect(snapshot.getByText('Simulated fixture · Revision 1 · Source time 0 s')).toBeVisible()
  await expect(snapshot.getByRole('article').filter({ hasText: 'Waiting parties' })).toContainText('0')
})

test('owner report shows the supplied observation and follows fixture changes on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const reportTab = page.getByRole('button', { name: 'Owner Report' })
  await reportTab.click()
  await expect(page.getByRole('heading', { name: 'Restaurant owner report' })).toBeVisible()
  const peak = page.getByRole('region', { name: 'Observed peak period' })
  await expect(peak.getByText('September 21, 2026')).toBeVisible()
  await expect(peak.getByText('6 of 6 tables occupied')).toBeVisible()
  await expect(peak.getByText('Illustrative occupancy')).toBeVisible()
  const snapshot = page.getByRole('region', { name: 'Current floor snapshot' })
  await expect(snapshot.getByText('0 occupied · 2 of 3 tables have known occupancy')).toBeVisible()
  await expect(snapshot.getByRole('listitem').filter({ hasText: 'Table 06' })).toContainText('Occupancy unknown')
  await expect(snapshot.getByText('Clear Table 02.')).toBeVisible()
  await page.getByRole('link', { name: 'Owner metrics' }).click()
  await expect(page.getByRole('heading', { name: 'Guest wait time' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  await page.getByRole('button', { name: 'Twin' }).click()
  await page.getByRole('button', { name: 'Check in party of four' }).click()
  await reportTab.click()
  await expect(snapshot.getByText('Simulated fixture · Revision 2 · Source time 60 s')).toBeVisible()
  await expect(snapshot.getByRole('article').filter({ hasText: 'Waiting parties' }).locator('strong')).toHaveText('1')
  await expect(snapshot.getByText('Clear Table 04.')).toBeVisible()
  await expect(page.locator('pre')).toHaveCount(0)
})

test('Home restores the initial camera after panning and zooming', async ({ page }) => {
  await page.goto('/')
  const floor = page.getByRole('region', { name: 'Restaurant floor' })
  await expect(floor.locator('.table-label strong')).toHaveCount(3)
  const canvas = floor.locator('canvas')
  await canvas.hover()
  const label = floor.locator('.table-label').filter({ hasText: 'Table 02' })
  const initial = await label.boundingBox()
  if (!initial) throw new Error('Table 02 label is missing in overview')
  const distanceToInitial = async () => {
    const current = await label.boundingBox()
    return current ? Math.hypot(current.x - initial.x, current.y - initial.y) : Infinity
  }
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('Restaurant canvas is unavailable')
  await page.mouse.wheel(0, -500)
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(bounds.x + bounds.width / 2 + 100, bounds.y + bounds.height / 2 + 50, { steps: 8 })
  await page.mouse.up({ button: 'right' })
  await expect.poll(distanceToInitial).toBeGreaterThan(10)
  await page.getByRole('button', { name: 'Home' }).click()
  await expect(floor).toHaveAttribute('data-focus', 'overview')
  await expect.poll(distanceToInitial).toBeLessThan(2)
})
