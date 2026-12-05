import { contractExample } from './contract-examples.mjs'
import { expect, test } from '@playwright/test'
import type { Snapshot, VenueLayout } from '../src/adapter'

test.skip(!process.env.FLOORMIND_TEST_CONTRACT, 'Run with npm run test:contract')

test('connected UI waits for ranked and committed snapshots and drops a retired session', async ({ page }) => {
  const venue = contractExample('## 4. Venue layout files') as VenueLayout
  const raw = contractExample('**F1 — fixture contextual operations:**') as Snapshot
  const replay = contractExample('**R1 — real Xynese replay') as Snapshot
  const before: Snapshot = {
    ...raw, revision: 1, tasks: [], waiting_parties: [],
    dispatch_hold: { hold: true, reason: 'Start of shift hold' },
    candidates: raw.candidates.map(candidate => ({ ...candidate, status: 'pending' })),
    ranking: { status: 'current', items: [
      { candidate_id: 'cnd_01', reason: 'Waiting longer', evidence_ids: [] },
      { candidate_id: 'cnd_02', reason: 'Also needs clearing', evidence_ids: [] },
    ] },
  }
  let state = before
  let posts: { path: string; body: Record<string, unknown> }[] = []
  let stateReads = 0
  await page.route('**/contract-api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/contract-api', '')
    if (path === '/events') return route.fulfill({ json: { events: [] } })
    if (route.request().method() === 'POST') {
      posts.push({ path, body: route.request().postDataJSON() })
      await route.fulfill({ json: { revision: state.revision + 1 } })
    } else if (path === '/state') {
      stateReads++
      await route.fulfill({ json: state })
    } else if (path === '/venue') {
      await route.fulfill({ json: venue })
    } else {
      await route.fulfill({ status: 404, json: { error: 'unavailable in this test' } })
    }
  })
  await page.goto('/')
  const queue = page.getByRole('region', { name: 'Ranked work' })
  const floor = page.getByRole('region', { name: 'Restaurant floor' })
  await expect(queue.getByRole('listitem').first()).toContainText('Waiting longer')
  await page.getByRole('button', { name: 'Follow priority' }).click()
  await expect(floor).toHaveAttribute('data-focus', 'tbl_01')
  await page.getByRole('button', { name: 'Check in party of four' }).click()
  await expect.poll(() => posts.length).toBe(1)
  expect(posts[0]).toMatchObject({ path: '/host/parties', body: { session_id: raw.session_id, size: 4 } })
  expect(posts[0].body.command_id).toMatch(/^cmd_/)
  await expect(page.getByRole('button', { name: 'Check in party of four' })).toBeDisabled()
  await expect(floor).toHaveAttribute('data-focus', 'tbl_01')

  state = {
    ...before, revision: 2, waiting_parties: raw.waiting_parties,
    ranking: { status: 'current', items: [
      { candidate_id: 'cnd_02', reason: 'No ready four-top', evidence_ids: [] },
      before.ranking!.items[0],
    ] },
  }
  await expect(queue.getByRole('listitem').first()).toContainText('No ready four-top')
  await expect(floor).toHaveAttribute('data-focus', 'tbl_02')
  await page.getByRole('button', { name: 'Release dispatch' }).click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts[1]).toMatchObject({ path: '/dispatch/hold', body: { session_id: raw.session_id, hold: false } })
  await expect(queue.getByRole('listitem')).toHaveCount(2)

  state = raw
  await page.getByRole('button', { name: 'Staff tasks' }).click()
  const staff = page.getByRole('region', { name: 'Staff work' })
  await expect(staff.getByText(/Assigned to Aisha/)).toBeVisible()
  await expect(staff.getByRole('button', { name: 'Report clearing done' })).toBeVisible()
  await page.getByRole('button', { name: 'Staff tasks' }).click()

  state = replay
  await expect(floor).toHaveAttribute('data-focus', 'overview')
  await expect(queue.getByText('Queue unavailable')).toBeVisible()
  const beforeLatePoll = stateReads
  state = raw
  await expect.poll(() => stateReads).toBeGreaterThan(beforeLatePoll)
  await expect(queue.getByText('Queue unavailable')).toBeVisible()
})

test('a lost check-in response retries its ID and the next party gets a new command', async ({ page }) => {
  const venue = contractExample('## 4. Venue layout files') as VenueLayout
  const raw = contractExample('**F1 — fixture contextual operations:**') as Snapshot
  let state: Snapshot = { ...raw, revision: 1, waiting_parties: [], ranking: null }
  const ids: string[] = []
  await page.route('**/contract-api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/contract-api', '')
    if (path === '/events') return route.fulfill({ json: { events: [] } })
    if (path === '/venue') return route.fulfill({ json: venue })
    if (path === '/state') return route.fulfill({ json: state })
    if (path !== '/host/parties') return route.fulfill({ status: 404, json: { error: 'Unavailable' } })
    ids.push(route.request().postDataJSON().command_id)
    if (ids.length === 1) return route.fulfill({ status: 503, json: { error: 'Response lost' } })
    return route.fulfill({ json: { revision: ids.length === 2 ? 2 : 4 } })
  })
  await page.goto('/')
  const checkIn = page.getByRole('button', { name: 'Check in party of four' })
  await expect(checkIn).toBeEnabled()
  await checkIn.click()

  const retry = page.getByRole('button', { name: 'Retry party check-in' })
  await expect(retry).toBeEnabled()
  state = { ...state, revision: 2, waiting_parties: [{ size: 4, status: 'waiting' }] }
  await expect(page.getByText(/Party of 4 waiting/)).toBeVisible()
  state = { ...state, revision: 3, waiting_parties: [{ size: 4, status: 'seated' }] }
  await expect(page.getByText('Dispatch enabled · No waiting party')).toBeVisible()
  await expect(checkIn).toBeDisabled()

  await retry.click()
  await expect(checkIn).toBeEnabled()
  expect(ids).toHaveLength(2)
  expect(ids[1]).toBe(ids[0])
  await checkIn.click()
  await expect.poll(() => ids.length).toBe(3)
  expect(ids[2]).not.toBe(ids[0])
  await expect(checkIn).toBeDisabled()
  state = { ...state, revision: 4, waiting_parties: [{ size: 4, status: 'waiting' }] }
  await expect(page.getByText(/Party of 4 waiting/)).toBeVisible()
})

test('an unconfirmed check-in leaves dispatch available and preserves the retry ID', async ({ page }) => {
  const venue = contractExample('## 4. Venue layout files') as VenueLayout
  const raw = contractExample('**F1 — fixture contextual operations:**') as Snapshot
  let state: Snapshot = {
    ...raw, revision: 1, waiting_parties: [],
    dispatch_hold: { hold: true, reason: 'Start of shift hold' },
  }
  const checkInIds: string[] = []
  await page.route('**/contract-api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/contract-api', '')
    if (path === '/events') return route.fulfill({ json: { events: [] } })
    if (path === '/venue') return route.fulfill({ json: venue })
    if (path === '/state') return route.fulfill({ json: state })
    if (path === '/host/parties') {
      checkInIds.push(route.request().postDataJSON().command_id)
      return route.fulfill({ status: 503, json: { error: 'Response lost' } })
    }
    if (path === '/dispatch/hold') {
      state = { ...state, revision: 2, dispatch_hold: { hold: false } }
      return route.fulfill({ json: { revision: state.revision } })
    }
    return route.fulfill({ status: 404, json: { error: 'Unavailable' } })
  })
  await page.goto('/')
  const checkIn = page.getByRole('button', { name: 'Check in party of four' })
  const release = page.getByRole('button', { name: 'Release dispatch' })
  await checkIn.click()
  await expect(page.getByRole('button', { name: /Retry/ })).toBeEnabled()
  await expect(checkIn).toBeDisabled()
  await release.click({ timeout: 2500 })
  await expect(page.getByText('Dispatch enabled · No waiting party')).toBeVisible()
  await expect(checkIn).toBeDisabled()
  await page.getByRole('button', { name: /Retry/ }).click()
  await expect.poll(() => checkInIds.length).toBe(2)
  expect(checkInIds[1]).toBe(checkInIds[0])
})

test('retry waits for an accepted post-failure poll and keeps keyboard focus pending', async ({ page }) => {
  const venue = contractExample('## 4. Venue layout files') as VenueLayout
  const raw = contractExample('**F1 — fixture contextual operations:**') as Snapshot
  const state = { ...raw, revision: 2, waiting_parties: [] }
  const polls: (() => Promise<void>)[] = []
  let posts = 0
  let finishRetry: (() => Promise<void>) | undefined
  await page.route('**/contract-api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/contract-api', '')
    if (path === '/demo/replay') return route.fulfill({ json: { reset_enabled: false } })
    if (path === '/events') return route.fulfill({ json: { events: [] } })
    if (path === '/venue') return route.fulfill({ json: venue })
    if (path === '/state') {
      if (polls.length === 0) {
        polls.push(async () => {})
        return route.fulfill({ json: state })
      }
      const revision = polls.length === 2 ? 1 : 2
      polls.push(() => route.fulfill({ json: { ...state, revision } }))
      return
    }
    if (++posts === 1) return route.fulfill({ status: 503, json: { error: 'Lost response' } })
    finishRetry = () => route.fulfill({ json: { revision: 2 } })
  })
  await page.goto('/')
  await expect.poll(() => polls.length).toBe(2)
  await page.getByRole('button', { name: 'Check in party of four' }).click()
  const retry = page.getByRole('button', { name: 'Retry party check-in' })
  await expect(retry).toBeDisabled()
  await polls[1]()
  await expect.poll(() => polls.length).toBe(3)
  await expect(retry).toBeDisabled()
  await polls[2]()
  await expect.poll(() => polls.length).toBe(4)
  await expect(retry).toBeDisabled()
  await polls[3]()
  await expect(retry).toBeEnabled()

  await retry.focus()
  await retry.press('Enter')
  await expect.poll(() => posts).toBe(2)
  await expect(retry).toBeFocused()
  await expect(retry).toBeDisabled()
  await retry.press('Enter')
  expect(posts).toBe(2)
  await finishRetry!()
})
