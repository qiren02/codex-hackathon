import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Snapshot, VenueLayout } from '../src/adapter'

test.skip(!process.env.FLOORMIND_TEST_CONTRACT, 'Run with npm run test:contract')

const contract = readFileSync(new URL('../docs/05-shared-contract-draft.md', import.meta.url), 'utf8')
function example<T>(section: string): T {
  const block = contract.split(section)[1]?.split('```json\n')[1]?.split('```')[0]
  if (!block) throw new Error(`No JSON example under ${section}`)
  return JSON.parse(block) as T
}

test('connected UI waits for ranked and committed snapshots and drops a retired session', async ({ page }) => {
  const venue = example<VenueLayout>('## 4. Venue layout files')
  const raw = example<Snapshot>('**F1 — fixture contextual operations:**')
  const replay = example<Snapshot>('**R1 — real Oshxona replay')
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
    if (route.request().method() === 'POST') {
      posts.push({ path, body: route.request().postDataJSON() })
      await route.fulfill({ json: { revision: state.revision } })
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
