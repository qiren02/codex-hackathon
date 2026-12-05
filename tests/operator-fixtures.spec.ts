import { contractExample } from './contract-examples.mjs'
import { expect, test, type Page, type Route } from '@playwright/test'
import type { Snapshot, VenueLayout } from '../src/adapter'

test.skip(!process.env.FLOORMIND_TEST_CONTRACT, 'Set FLOORMIND_TEST_CONTRACT=1 to run HTTP fixture tests')

type Stamps = { demand_rev: number; staff_rev: number; candidate_rev: number }
type Dependencies = { table_rev: Record<string, number> } & Partial<Stamps>
type Decision = NonNullable<Snapshot['decisions']>[number] & {
  incident_id?: string
  candidate_ids?: string[]
  evidence_ids: string[]
  decided_at: string
  commit_result: string | null
  depends_on: Dependencies
}

type FixtureState = Snapshot & {
  stamps: Stamps
  incidents: {
    incident_id: string; table_id: string; kind: string; status: string
    opened_video_s: number; expires_at: string | null; evidence_id: string; provenance: string
  }[]
  decisions: Decision[]
  tables: (Snapshot['tables'][number] & {
    perception_state: string; operational_status: string | null; table_rev: number
    open_incident_ids: string[]; open_candidate_ids: string[]; open_task_ids: string[]
  })[]
  candidates: (Snapshot['candidates'][number] & { task_id: string | null })[]
  tasks: (Snapshot['tasks'][number] & {
    candidate_id: string; decision_id: string; evidence_ids: string[]; created_video_s: number
  })[]
  ranking: (NonNullable<Snapshot['ranking']> & {
    candidate_ids: string[]
    depends_on: Dependencies
    items: (NonNullable<Snapshot['ranking']>['items'][number] & { rank: number })[]
  }) | null
}

const venue = contractExample('## 4. Venue layout files') as VenueLayout
const f1 = contractExample('**F1 — fixture contextual operations:**') as FixtureState
const r1 = contractExample('**R1 — real Xynese replay') as FixtureState
const evidence = contractExample('Evidence resources for F1') as { evidence_id: string }[]

async function connect(page: Page, state: () => unknown, revisions: Record<string, number> = {},
  events?: (route: Route) => Promise<void>) {
  const posts: { path: string; body: Record<string, unknown> }[] = []
  await page.route('**/contract-api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/contract-api', '')
    if (request.method() === 'POST') {
      posts.push({ path, body: request.postDataJSON() })
      if (revisions[path] != null) {
        await route.fulfill({ json: { revision: revisions[path] } })
        return
      }
    } else if (request.method() === 'GET') {
      if (path === '/state') return route.fulfill({ json: state() })
      if (path === '/venue') return route.fulfill({ json: venue })
      if (path === '/events') {
        if (events) return events(route)
        return route.fulfill({ json: { events: [] } })
      }
      const record = evidence.find(item => path === `/evidence/${item.evidence_id}`)
      if (record) return route.fulfill({ json: record })
      if (/^\/evidence\/evd_[a-f0-9]+\/crop\.jpg$/.test(path)) {
        return route.fulfill({ contentType: 'image/png', body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XH0sAAAAASUVORK5CYII=', 'base64',
        ) })
      }
    }
    await route.fulfill({ status: 404, json: { error: 'No fixture response for this request' } })
  })
  await page.goto('/')
  return posts
}

test('T1 wait records the supplied timed decision without surfacing a recommendation or staff task', async ({ page }) => {
  const opened: FixtureState = {
    ...r1, session_id: 'ses_20261204T040000_a107', revision: 7, replay_id: null, mode: 'fixture', footage_kind: 'none',
    tables: r1.tables.map(table => table.table_id === 'tbl_01' ? {
      ...table, occupancy: 'occupied', occupant_count: 2, readiness: null, perception_state: 'occupied',
      reason: 'seated_person_5s', provenance: 'simulation', last_reliable_video_s: 13.1, table_rev: 1,
      evidence_id: 'evd_0000000000000001', open_incident_ids: ['inc_01'],
    } : {
      ...table, occupancy: 'unknown', readiness: 'unknown', perception_state: 'unknown', reason: undefined,
      provenance: 'inferred', state_since_video_s: 0, last_reliable_video_s: null, table_rev: 0,
      evidence_id: null, evidence_crop_url: null,
    }),
    incidents: [{
      incident_id: 'inc_01', table_id: 'tbl_01', kind: 'likely_departure', status: 'open',
      opened_video_s: 13.1, expires_at: '2026-12-04T04:00:20Z',
      evidence_id: 'evd_0000000000000001', provenance: 'simulation',
    }],
    staff: [{ staff_id: 'stf_aisha', name: 'Aisha', role: 'server', checked_in: true, available: true, eligible_for_new_task: true }],
    stamps: { demand_rev: 0, staff_rev: 1, candidate_rev: 0 },
  }
  let state = opened
  const posts = await connect(page, () => state)
  const queue = page.getByRole('region', { name: 'Ranked work' })
  await expect(queue.getByText('Queue unavailable')).toBeVisible()

  state = {
    ...opened, revision: 8,
    decisions: [{
      decision_id: 'dec_wait', kind: 'timed_check', incident_id: 'inc_01', choice: 'wait', status: 'ok',
      reason: 'Departure cue is inconclusive', evidence_ids: ['evd_0000000000000001'],
      decided_at: '2026-12-04T04:00:02Z', commit_result: null, depends_on: { table_rev: { tbl_01: 1 }, staff_rev: 1 },
    }],
  }
  await expect(queue.getByText(/wait: Departure cue is inconclusive/)).toBeVisible()
  await expect(queue.getByText('Queue unavailable')).toBeVisible()
  await expect(queue.getByRole('listitem')).toHaveCount(0)
  await expect(queue.getByRole('region', { name: 'Unranked recommendations' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Staff tasks' }).click()
  const staff = page.getByRole('region', { name: 'Staff work' })
  await expect(staff.getByText('Aisha · Eligible for new work')).toBeVisible()
  await expect(staff.getByText('No committed staff tasks')).toBeVisible()
  await expect(staff.getByRole('article')).toHaveCount(0)
  expect(posts).toEqual([])
})

test('F1b renders the supplied rank when a ready four-top can seat the same waiting party', async ({ page }) => {
  const first = {
    candidate_id: 'cnd_01', reason: 'T1 has waited longer for clearing', evidence_ids: ['evd_0000000000000001'],
  }
  const second = {
    candidate_id: 'cnd_02', reason: 'No ready table seats the party of four', evidence_ids: ['evd_0000000000000003'],
  }
  const pending: FixtureState = {
    ...f1, revision: 17, dispatch_hold: { hold: true, reason: 'Start-of-shift hold' }, tasks: [],
    stamps: { demand_rev: 1, staff_rev: 3, candidate_rev: 2 },
    staff: f1.staff.map(member => ({ ...member, committed_task_id: null, eligible_for_new_task: member.available })),
    tables: f1.tables.map(table => ({ ...table,
      operational_status: null, open_task_ids: [],
      open_candidate_ids: table.table_id === 'tbl_02' ? ['cnd_02'] : table.open_candidate_ids,
    })),
    candidates: f1.candidates.map(candidate => ({ ...candidate, status: 'pending', task_id: null })),
    decisions: [...f1.decisions.slice(0, 2), { ...f1.decisions[2], choice: 'rank_pending', commit_result: null }],
    ranking: {
      ...f1.ranking!, decision_id: 'dec_03', candidate_ids: ['cnd_02', 'cnd_01'],
      items: [{ ...second, rank: 1 }, { ...first, rank: 2 }],
      depends_on: f1.decisions[2].depends_on,
    },
  }
  let state = pending
  const posts = await connect(page, () => state)
  const queue = page.getByRole('region', { name: 'Ranked work' })
  const floor = page.getByRole('region', { name: 'Restaurant floor' })
  const ranked = queue.getByRole('listitem')
  const follow = page.getByRole('button', { name: 'Follow priority' })
  await expect(queue.getByText(/Party of 4 waiting/)).toBeVisible()
  await expect(ranked).toHaveText([/Clear T2.*No ready table seats the party of four/, /Clear T1.*waited longer/])
  await follow.click()
  await expect(floor).toHaveAttribute('data-focus', 'tbl_02')

  // Both cases use matching inputs and independent session IDs. Orders are supplied by the test snapshots.
  const readyDecision: Decision = {
    ...pending.decisions[2], candidate_ids: ['cnd_01', 'cnd_02'],
    reason: 'T3 can seat the party of four', evidence_ids: ['evd_0000000000000003'],
  }
  state = {
    ...pending, session_id: 'ses_20261204T040000_f1b0',
    tables: pending.tables.map(table => table.table_id === 'tbl_03'
      ? { ...table, readiness: 'ready', perception_state: 'ready', reason: 'tabletop_clear' } : table),
    decisions: [...pending.decisions.slice(0, 2), readyDecision],
    ranking: {
      ...pending.ranking!, candidate_ids: ['cnd_01', 'cnd_02'],
      items: [{ ...first, rank: 1 }, { ...second, rank: 2, reason: 'T3 can seat the party of four' }],
    },
  }
  await expect(ranked).toHaveText([/Clear T1.*waited longer/, /Clear T2.*T3 can seat the party of four/])
  await expect(queue.getByText(/Party of 4 waiting/)).toBeVisible()
  await expect(floor).toHaveAttribute('data-focus', 'overview')
  await expect(floor.getByText(/T3[, ·]+4 seats.*Ready/)).toBeVisible()
  await follow.click()
  await expect(floor).toHaveAttribute('data-focus', 'tbl_01')
  const details = queue.getByRole('region', { name: 'Details' })
  await expect(details.getByText('Decision evidence: evd_0000000000000001')).toBeVisible()
  await expect(details.getByText('Fixture verdict: supported')).toBeVisible()
  await queue.getByRole('button', { name: /Clear T2/ }).click()
  await expect(details.getByText(/T3 · Camera cam_xynese_1 · Source time 75.0 s · fixture_script/)).toBeVisible()
  const cited = details.getByRole('img', { name: 'Cited crop for T3' })
  await expect(cited).toHaveAttribute('src', '/contract-api/evidence/evd_0000000000000003/crop.jpg')
  await expect.poll(() => cited.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  expect(posts).toEqual([])
})

test('Ben availability waits for the snapshot and preserves the committed T2 assignee when T1 is assigned', async ({ page }) => {
  let state = f1
  const posts = await connect(page, () => state, { '/staff/stf_ben/availability': 21 })
  await page.getByRole('button', { name: 'Staff tasks' }).click()
  const staff = page.getByRole('region', { name: 'Staff work' })
  const markAvailable = staff.getByRole('button', { name: 'Mark available · Ben' })
  const t2 = staff.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Clear table · T2' }) })
  await expect(t2.getByText(/Assigned to Aisha/)).toBeVisible()
  await expect(staff.getByText('Ben · Unavailable for new work')).toBeVisible()
  await markAvailable.click()
  await expect(page.getByRole('status').filter({ hasText: 'accepted' })).toBeVisible()
  expect(posts).toEqual([{
    path: '/staff/stf_ben/availability',
    body: { session_id: f1.session_id, command_id: expect.stringMatching(/^cmd_/), available: true },
  }])
  await expect(markAvailable).toBeDisabled()
  await expect(staff.getByText('Ben · Unavailable for new work')).toBeVisible()
  await expect(staff.getByRole('article')).toHaveCount(1)
  await expect(t2.getByText(/Assigned to Aisha/)).toBeVisible()

  state = {
    ...f1, revision: 21, stamps: { ...f1.stamps, staff_rev: 5 },
    staff: f1.staff.map(member => member.staff_id === 'stf_ben'
      ? { ...member, available: true, eligible_for_new_task: true } : member),
    ranking: { ...f1.ranking!, status: 'stale' },
  }
  await expect(staff.getByText('Ben · Eligible for new work')).toBeVisible()
  await expect(staff.getByRole('button', { name: 'Mark unavailable · Ben' })).toBeEnabled()
  await expect(staff.getByRole('article')).toHaveCount(1)
  await expect(t2.getByText(/Assigned to Aisha/)).toBeVisible()

  const assignment: Decision = {
    ...f1.decisions[3], decision_id: 'dec_05', choice: 'assign_top', reason: 'Ben is available for the pending clear',
    commit_result: 'assigned', depends_on: { ...f1.decisions[3].depends_on, staff_rev: 5 },
  }
  const task = {
    ...f1.tasks[0], task_id: 'tsk_02', candidate_id: 'cnd_01', incident_id: 'inc_01', decision_id: 'dec_05',
    assignee_staff_id: 'stf_ben', table_id: 'tbl_01', status: 'assigned' as const, reason: assignment.reason,
    evidence_ids: ['evd_0000000000000001'], verification: f1.candidates[0].verification,
  }
  state = {
    ...state, revision: 22, stamps: { ...state.stamps, staff_rev: 6, candidate_rev: 4 },
    decisions: [...f1.decisions, assignment],
    staff: state.staff.map(member => member.staff_id === 'stf_ben'
      ? { ...member, committed_task_id: 'tsk_02', eligible_for_new_task: false } : member),
    candidates: f1.candidates.map(candidate => candidate.candidate_id === 'cnd_01'
      ? { ...candidate, status: 'dispatched', task_id: 'tsk_02' } : candidate),
    tables: f1.tables.map(table => table.table_id === 'tbl_01'
      ? { ...table, open_candidate_ids: [], open_task_ids: ['tsk_02'] } : table),
    tasks: [...f1.tasks, task],
  }
  await expect(t2.getByText(/Assigned to Aisha/)).toBeVisible()
  await expect(t2.getByRole('button', { name: 'Report clearing done' })).toBeEnabled()
  await staff.getByLabel('Server').selectOption('stf_ben')
  const t1 = staff.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Clear table · T1' }) })
  await expect(t1.getByText(/Assigned to Ben/)).toBeVisible()
  await expect(t1.getByRole('button', { name: 'Acknowledge' })).toBeEnabled()
  await expect(t2).toHaveCount(0)
  await expect(staff.getByRole('article')).toHaveCount(1)
  await staff.getByLabel('Server').selectOption('stf_aisha')
  await expect(t2.getByText(/Assigned to Aisha/)).toBeVisible()
  expect(posts).toHaveLength(1)
})

test('owner report counts simulated table facts and labels replay camera coverage', async ({ page }) => {
  let state = f1
  await connect(page, () => state)
  await page.getByRole('button', { name: 'Owner Report' }).click()
  const snapshot = page.getByRole('region', { name: 'Current floor snapshot' })
  const ready = snapshot.getByRole('article').filter({ hasText: 'Ready to seat' }).locator('strong')
  const table4 = snapshot.getByRole('listitem').filter({ hasText: 'T4' })

  await expect(snapshot.getByText('0 occupied · 4 of 4 tables have known occupancy')).toBeVisible()
  await expect(ready).toHaveText('1 of 4')
  await expect(table4).toContainText('Vacant · ready')

  state = r1
  await expect(snapshot.getByText('1 occupied · 1 of 4 tables have known occupancy')).toBeVisible()
  await expect(ready).toHaveText('0 of 1')
  await expect(table4).toContainText('Occupancy unknown')
  await expect(table4).toContainText('Outside camera coverage')
})

test('owner summary renders supplied window, limits, and constraint evidence', async ({ page }) => {
  let state = f1
  const posts = await connect(page, () => state)
  const owner = page.getByRole('region', { name: 'Owner summary' })
  await expect(owner.getByText('Summary unavailable')).toBeVisible()

  state = { ...f1, revision: 21, owner_summary: {
    status: 'available', window: { from_video_s: 30, to_video_s: 75 },
    source: 'fixture_script', sample_size: 1, evidence_ids: ['evd_0000000000000002'],
    coverage: { source_kind: 'fixture_script', usable_cases: 1, unknown_duration_s: 15 },
    constraints: [
      { kind: 'reset_delay', evidence_ids: ['evd_0000000000000002'] },
      { kind: 'table_mix_mismatch', evidence_ids: ['evd_0000000000000004'] },
    ],
    next_action: 'Review clearing handoffs before changing the table mix.',
  } }
  await expect(owner.getByText('Review clearing handoffs before changing the table mix.')).toBeVisible()
  await expect(owner.getByText('Source time 30–75 s')).toBeVisible()
  await expect(owner.getByText('Summary source: fixture_script')).toBeVisible()
  await expect(owner.getByText('Sample size: 1')).toBeVisible()
  await expect(owner.getByText('Summary evidence: evd_0000000000000002')).toBeVisible()
  await owner.getByText('Observation coverage').click()
  await expect(owner.locator('dl > div').filter({ hasText: 'Usable cases' })).toHaveText('Usable cases1')
  await expect(owner.locator('dl > div').filter({ hasText: 'Unknown time' })).toHaveText('Unknown time15 s')
  await expect(owner.getByText('reset delay · Evidence evd_0000000000000002')).toBeVisible()
  await expect(owner.getByText('table mix mismatch · Evidence evd_0000000000000004')).toBeVisible()

  state = { ...f1, revision: 22, owner_summary: {
    status: 'insufficient_evidence', window: { from_video_s: 0, to_video_s: 30 },
    coverage: { source_kind: 'fixture_script', usable_cases: 0, unknown_duration_s: 30 }, constraints: [],
  } }
  await expect(owner.getByText('Insufficient evidence')).toBeVisible()
  await expect(owner.getByText('Source time 0–30 s')).toBeVisible()
  await expect(owner.getByText(/Review clearing handoffs|reset delay|table mix mismatch/)).toHaveCount(0)

  state = { ...state, revision: 23, owner_summary: {
    ...state.owner_summary!, status: 'available',
    next_action: { invalid: 'object' } as unknown as string,
  } }
  await expect(page.getByText('Shared state refresh failed.', { exact: false })).toBeVisible()
  await expect(owner.getByText('Insufficient evidence')).toBeVisible()
  state = { ...state, owner_summary: { status: 'available', next_action: 'Review confirmed coverage.' } }
  await expect(owner.getByText('Review confirmed coverage.')).toBeVisible()
  await expect(page.getByText('Shared state refresh failed.', { exact: false })).toHaveCount(0)
  state = { ...state, revision: 24, owner_summary: {
    ...state.owner_summary!, evidence_ids: 'not an array' as unknown as string[],
  } }
  await expect(page.getByText('Shared state refresh failed.', { exact: false })).toBeVisible()
  await expect(owner.getByText('Review confirmed coverage.')).toBeVisible()
  state = { ...state, owner_summary: { status: 'available', next_action: 'Coverage recovered.', evidence_ids: [],
    coverage: { unit: 'source_seconds', denominator_s: 24, known_s: 20, unknown_s: 4, overlap_s: 2, sources: ['simulation'],
      limits: ['One table was out of view.'] } } }
  await expect(owner.getByText('Coverage recovered.')).toBeVisible()
  await page.getByRole('button', { name: 'Owner Report' }).click()
  const reportOwner = page.getByRole('region', { name: 'Current floor snapshot' }).getByRole('region', { name: 'Owner summary' })
  await expect(reportOwner.getByText('Coverage recovered.')).toBeVisible()
  await reportOwner.getByText('Observation coverage').click()
  await expect(reportOwner.locator('dl > div').filter({ hasText: 'Time with known coverage' })).toHaveText('Time with known coverage20 s')
  await expect(reportOwner.getByText('One table was out of view.')).toBeVisible()
  await expect(page.locator('pre')).toHaveCount(0)
  expect(posts).toEqual([])
})

test('T1 committed readiness reaches staff, with report and later evidence separate', async ({ page }) => {
  const sessionId = 'ses_20261204T040000_a108'
  const staffId = 'stf_aisha'
  const taskId = 'tsk_01'
  const incidentId = 'inc_01'
  const { candidate_id, decision_id } = f1.tasks[0]
  let state: FixtureState = {
    ...r1, session_id: sessionId, revision: 1, replay_id: null, mode: 'fixture', footage_kind: 'none',
    dispatch_hold: { hold: false },
    staff: [{ staff_id: staffId, name: 'Aisha', role: 'server', checked_in: true, available: true, eligible_for_new_task: true }],
  }
  const ackPath = `/tasks/${taskId}/ack`
  const reportPath = `/tasks/${taskId}/report-done`
  const posts = await connect(page, () => state, { [ackPath]: 3, [reportPath]: 4 })
  await page.getByRole('button', { name: 'Staff tasks' }).click()
  const staff = page.getByRole('region', { name: 'Staff work' })
  await expect(staff.getByText('No committed staff tasks')).toBeVisible()

  const readyCheck: FixtureState['tasks'][number] = {
    task_id: taskId, candidate_id, decision_id, incident_id: incidentId,
    table_id: 'tbl_01', assignee_staff_id: staffId, task_type: 'readiness_check', status: 'assigned',
    reason: 'Fixture cue suggests the party may be leaving', created_video_s: 13.1,
    evidence_ids: ['evd_0000000000000001'], physical_outcome: { status: 'pending' },
  }
  const observedStart = Date.now()
  state = { ...state, revision: 2, tasks: [readyCheck], staff: state.staff.map(member => ({
    ...member, committed_task_id: taskId, eligible_for_new_task: false,
  })) }
  const card = staff.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Check readiness · T1' }) })
  const ack = card.getByRole('button', { name: 'Acknowledge' })
  await expect(ack).toBeEnabled()
  const delivery = staff.getByText(/First actionable render:/)
  await expect(delivery).toContainText(taskId)
  await expect(delivery).toContainText(`Incident ${incidentId} · Server Aisha`)
  const renderedAt = (await delivery.innerText()).match(/\d{4}-\d{2}-\d{2}T[^\s]+Z/)?.[0]
  expect(Date.parse(renderedAt ?? '')).toBeGreaterThanOrEqual(observedStart)
  expect(Date.parse(renderedAt ?? '')).toBeLessThanOrEqual(Date.now())

  await ack.click()
  await expect(ack).toBeDisabled()
  expect(posts[0]).toMatchObject({ path: ackPath, body: { session_id: sessionId, staff_id: staffId } })
  await expect(card.getByRole('button', { name: 'Report table ready', exact: true })).toHaveCount(0)

  state = { ...state, revision: 3, tasks: [{ ...readyCheck, status: 'acknowledged' }] }
  await card.getByRole('button', { name: 'Report table ready', exact: true }).click()
  await expect(card.getByText('Awaiting updated task snapshot…')).toBeVisible()
  expect(posts[1]).toMatchObject({ path: reportPath, body: { session_id: sessionId, staff_id: staffId, outcome: 'table_ready' } })

  const completed = { ...readyCheck, status: 'completed' as const, reported: { outcome: 'table_ready' as const } }
  state = { ...state, revision: 4, tasks: [completed], staff: state.staff.map(member => ({
    ...member, committed_task_id: null, eligible_for_new_task: true,
  })) }
  await expect(card.getByText('Completed', { exact: true })).toBeVisible()
  await expect(card.getByText('Table ready', { exact: true })).toBeVisible()
  await expect(card.getByText('Awaiting evidence')).toBeVisible()
  await expect(staff.getByText('Aisha · Eligible for new work')).toBeVisible()

  state = { ...state, revision: 5, tasks: [{ ...completed, physical_outcome: {
    status: 'resolved', evidence_id: 'evd_0000000000000009', provenance: 'simulation',
  } }] }
  await expect(card.getByText('Simulated outcome · Verified from evidence')).toBeVisible()
  await expect(card.getByText('Completed', { exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Acknowledge' })).toHaveCount(0)
})

test('table selection lists ranked, held, and committed work without choosing a task', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
      if (type.startsWith('webgl')) return null
      return Reflect.apply(getContext, this, [type, ...args])
    } as typeof getContext
  })
  const onT2 = { candidate_id: 'cnd_03', table_id: 'tbl_02', task_type: 'guest_check',
    status: 'pending', reason: 'Check on the guest', task_id: null }
  const held = { ...onT2, candidate_id: 'cnd_04', task_type: 'readiness_check', hold_reason: 'Waiting for fresh evidence' }
  let state: FixtureState = {
    ...f1,
    guest_requests: [{ table_id: 'tbl_02', status: 'open' }],
    candidates: [...f1.candidates, onT2, held],
    ranking: { ...f1.ranking!, candidate_ids: [...f1.ranking!.candidate_ids, onT2.candidate_id],
      items: [...f1.ranking!.items, { candidate_id: onT2.candidate_id, reason: onT2.reason, rank: 2, evidence_ids: [] }] },
  }
  await connect(page, () => state)
  await page.getByRole('region', { name: 'Restaurant floor' }).getByRole('button', { name: /T2, 4 seats/ }).click()
  const details = page.getByRole('region', { name: 'Details' })
  await expect(page.getByRole('region', { name: 'Restaurant floor' })
    .getByRole('button', { name: /T2.*Guest assistance requested/ })).toBeVisible()
  await expect(details.getByRole('button', { name: /Assist guests at T2/ })).toBeVisible()
  await expect(details.getByRole('button', { name: /Waiting for fresh evidence/ })).toBeVisible()
  await details.getByRole('button', { name: 'clear table · acknowledged' }).click()
  await expect(details.getByText('clear table · acknowledged', { exact: true })).toBeVisible()
  await expect(details.getByText('Assigned to Aisha', { exact: true })).toBeVisible()
  await expect(details.getByText(`Task evidence: ${f1.tasks[0].evidence_ids.join(', ')}`)).toBeVisible()
  await expect(details.getByRole('img', { name: /Cited crop for/ }).first()).toBeVisible()

  state = { ...state, revision: state.revision + 1, tasks: state.tasks.map(task => ({
    ...task, status: 'resolved', physical_outcome: { status: 'resolved', provenance: 'simulation' },
  })) }
  await expect(details.getByText('clear table · resolved', { exact: true })).toBeVisible()
  await expect(details.getByText('Physical outcome: resolved · simulated')).toBeVisible()

  state = r1
  const floor = page.getByRole('region', { name: 'Restaurant floor' })
  await expect(floor.getByRole('button', { name: /T2, (?:≈8|4) seats · Occupied/ })).toBeVisible()
  await expect(floor.getByRole('button', { name: /Unmonitored/ })).toHaveCount(3)
})

test('an incomplete newer snapshot preserves the accepted view until a full refresh', async ({ page }) => {
  let state: unknown = f1
  await connect(page, () => state)
  const queue = page.getByRole('region', { name: 'Ranked work' })
  await expect(queue.getByRole('listitem').first()).toContainText('Only pending work')
  const incomplete = { ...f1, staff: undefined, revision: f1.revision + 1, ranking: null }
  state = incomplete
  await expect(page.getByText('Shared state refresh failed.', { exact: false })).toBeVisible()
  await expect(queue.getByRole('listitem').first()).toContainText('Only pending work')
  await expect(queue.getByText('Showing the last accepted ranking.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Follow priority' })).toBeDisabled()
  state = { ...incomplete, staff: f1.staff, agent: { status: 'unavailable', detail: 'Model connection lost' } }
  await expect(queue.getByText('Queue unavailable')).toBeVisible()
  await expect(queue.getByText('Agent status · unavailable · Model connection lost')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Follow priority' })).toBeEnabled()
  await expect(page.getByText('Shared state refresh failed.', { exact: false })).toHaveCount(0)
})

test('malformed dispatch and task fields preserve the last accepted floor', async ({ page }) => {
  let state: unknown = f1
  await connect(page, () => state)
  const floor = page.getByRole('region', { name: 'Restaurant floor' })
  const refreshError = page.getByText('Shared state refresh failed.', { exact: false })
  await page.getByRole('button', { name: 'Staff tasks' }).click()
  await expect(page.getByText('Assigned to Aisha')).toBeVisible()

  const invalidRows = [
    { dispatch_hold: { hold: true, reason: { invalid: true } } },
    { tasks: f1.tasks.map(task => ({ ...task, task_type: 'unsupported' })) },
  ]
  for (const [index, fields] of invalidRows.entries()) {
    const valid = { ...f1, revision: f1.revision + index + 1 }
    state = { ...valid, ...fields }
    await expect(refreshError).toBeVisible()
    await expect(floor).toBeVisible()
    await expect(page.getByText('Assigned to Aisha')).toBeVisible()
    state = valid
    await expect(refreshError).toHaveCount(0)
  }
})

test('replay retries a transient event lookup failure while showing unavailable provenance', async ({ page }) => {
  const current = { ...f1, session_id: r1.session_id, mode: r1.mode, replay_id: r1.replay_id }
  let state: FixtureState = current
  let eventLookups = 0
  let markFirstFailure!: () => void
  const firstFailure = new Promise<void>(resolve => { markFirstFailure = resolve })
  await connect(page, () => state, {}, async route => {
    eventLookups += 1
    if (eventLookups === 1) {
      await route.fulfill({ status: 503, json: { error: 'Temporary event lookup failure' } })
      markFirstFailure()
      return
    }
    await route.fulfill({ json: {
      session_id: current.session_id,
      events: [{ type: 'session_started', payload: { label: 'Controlled test: simulated cue' } }],
    } })
  })
  await firstFailure
  await expect(page.getByText('Replay session · provenance unavailable', { exact: true })).toBeVisible()
  await expect(page.getByText('Replay session · Controlled test: simulated cue')).toBeVisible()
  expect(eventLookups).toBe(2)
})

test('replay displays its session label and hides superseded ranking reasons', async ({ page }) => {
  const current = { ...f1, session_id: r1.session_id, mode: r1.mode, replay_id: r1.replay_id }
  let state: FixtureState = current
  await connect(page, () => state, {}, route => route.fulfill({ json: {
    session_id: current.session_id,
    events: [{ type: 'session_started', payload: { label: 'Controlled test: simulated cue' } }],
  } }))
  await expect(page.getByText('Replay session · Controlled test: simulated cue')).toBeVisible()

  const queue = page.getByRole('region', { name: 'Ranked work' })
  const top = queue.getByRole('listitem').first()
  await expect(top).toContainText('Only pending work')
  state = { ...current, revision: current.revision + 1, ranking: { ...current.ranking!, status: 'stale' } }
  await expect(queue.getByText('Updating priorities. Showing the previous order.')).toBeVisible()
  await expect(top).toContainText('Clear T1')
  await expect(top).not.toContainText('Only pending work')
  state = { ...current, revision: current.revision + 2 }
  await expect(top).toContainText('Only pending work')
})

test('a labeled fixture keeps its provenance and distinguishes stale ranked from current unranked work', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
      if (type.startsWith('webgl')) return null
      return Reflect.apply(getContext, this, [type, ...args])
    } as typeof getContext
  })
  const fixture = {
    ...f1,
    ranking: { ...f1.ranking!, status: 'stale' as const },
    candidates: [...f1.candidates, {
      candidate_id: 'cnd_guest', table_id: 'tbl_01', task_type: 'guest_check', status: 'pending',
      reason: 'Host requested assistance', task_id: null,
    }],
  }
  await connect(page, () => fixture, {}, route => route.fulfill({ json: {
    session_id: fixture.session_id,
    events: [{ type: 'session_started', payload: { label: 'Controlled T1: simulated cue' } }],
  } }))
  await expect(page.getByText('Simulated fixture', { exact: true })).toBeVisible()
  await expect(page.getByText('Fixture session · Controlled T1: simulated cue')).toBeVisible()

  const floor = page.getByRole('region', { name: 'Restaurant floor' })
  await floor.getByRole('button', { name: /T1, 2 seats/ }).click()
  const details = page.getByRole('region', { name: 'Details' })
  await expect(details.getByRole('button', { name: 'Clear T1 · Previous ranking' })).toBeVisible()
  await expect(details.getByText('Only pending work')).toHaveCount(0)
  await details.getByRole('button', { name: /Assist guests at T1.*Host requested assistance/ }).click()
  await expect(details.getByText('Host requested assistance', { exact: true })).toBeVisible()
})

test('an unbroken replay label wraps inside a 390 pixel viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const label = 'ContinuousReplay'.repeat(8)
  await connect(page, () => r1, {}, route => route.fulfill({ json: {
    session_id: r1.session_id,
    events: [{ type: 'session_started', payload: { label } }],
  } }))
  await expect(page.getByText(`Replay session · ${label}`, { exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('Twin and Live Feed share the matching corrected replay clock across tabs', async ({ page }) => {
  const camera = {
    replays: [{ replay_id: 'xynese_202812', time_scale: 1.4, usable_until_s: 24.25 }],
  }
  let state: Snapshot = { ...r1, replay_id: 'xynese_202812', feed: {
    status: 'playing', last_new_frame_video_s: 7, playback_speed: 1,
  } }
  let stateUnavailable = false
  await page.route('**/contract-api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/contract-api/state': return stateUnavailable ? route.fulfill({ status: 503 }) : route.fulfill({ json: state })
      case '/contract-api/venue': return route.fulfill({ json: { ...venue, camera } })
      case '/contract-api/events': return route.fulfill({ json: { events: [] } })
      case '/contract-api/demo/replay': return route.fulfill({ json: { reset_enabled: false } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
  await page.goto('/')
  const video = page.locator('video')
  await expect(video).toHaveAttribute('src', /VID_20261204_202812/)
  await video.evaluate(player => {
    const play = player.play.bind(player)
    let handlingClick = false
    document.addEventListener('click', () => { handlingClick = true }, true)
    document.addEventListener('click', () => { handlingClick = false })
    player.play = () => {
      player.dataset.playedDuringClick ??= String(handlingClick && player.muted)
      return play()
    }
  })
  await page.getByRole('button', { name: 'Play Twin feed' }).click()
  await expect(video).toHaveAttribute('data-played-during-click', 'true')
  await expect(page.getByRole('region', { name: 'Live Feed', exact: true })).toHaveCount(0)
  expect(await video.evaluate(player => player.getBoundingClientRect().width)).toBeGreaterThan(0)
  await expect.poll(() => video.evaluate(player => player.paused)).toBe(false)
  await expect(page.getByRole('region', { name: 'Restaurant floor' }).getByText(/≈8 seats/).first()).toBeVisible()
  await expect.poll(() => video.evaluate(player => player.currentTime)).toBeGreaterThan(5.1)
  await expect.poll(() => video.evaluate(player => player.playbackRate)).toBeCloseTo(1 / 1.4)
  await video.evaluate(player => { player.dataset.samePlayer = 'yes' })
  await page.getByRole('button', { name: 'Live Feed' }).click()
  const liveFeed = page.getByRole('region', { name: 'Live Feed', exact: true })
  await expect(video).toBeVisible()
  await expect(video).toHaveAttribute('data-same-player', 'yes')
  await expect(liveFeed.getByText('Replay matched to the Twin session')).toBeVisible()

  state = { ...state, feed: { ...state.feed!, last_new_frame_video_s: 14 } }
  await expect.poll(() => video.evaluate(player => player.currentTime)).toBeGreaterThanOrEqual(10)
  await page.getByRole('button', { name: 'Pause Live Feed feed' }).click()
  await expect.poll(() => video.evaluate(player => player.paused)).toBe(true)
  const pausedAt = await video.evaluate(player => player.currentTime)
  state = { ...state, feed: { ...state.feed!, last_new_frame_video_s: 21 } }
  await expect(liveFeed.getByText('Replay time 15.0 s')).toBeVisible()
  expect(await video.evaluate(player => player.currentTime)).toBeCloseTo(pausedAt, 0)

  await video.evaluate(player => player.dispatchEvent(new Event('error')))
  await expect(liveFeed.getByText('This clip is unavailable.')).toBeVisible()
  state = { ...state, session_id: 'ses_replay_restart', revision: 1,
    feed: { ...state.feed!, last_new_frame_video_s: 0 } }
  await expect(video).not.toHaveAttribute('data-same-player', 'yes')
  await expect(liveFeed.getByText('This clip is unavailable.')).not.toBeVisible()
  await expect.poll(() => video.evaluate(player => player.currentTime)).toBe(0)
  await page.getByRole('button', { name: 'Play Live Feed feed' }).click()
  await expect.poll(() => video.evaluate(player => player.paused)).toBe(false)
  stateUnavailable = true
  await expect(liveFeed.getByText('Replay paused · shared state is stale')).toBeVisible()
  await expect(liveFeed.getByText('Replay matched to the Twin session')).not.toBeVisible()
  await expect.poll(() => video.evaluate(player => player.paused)).toBe(true)

  state = { ...state, feed: { ...state.feed!, last_new_frame_video_s: 33.76 } }
  stateUnavailable = false
  await expect.poll(() => video.evaluate(player => player.currentTime)).toBeGreaterThan(24)
  await expect.poll(() => video.evaluate(player => player.paused)).toBe(true)
  expect(await video.evaluate(player => player.currentTime)).toBeLessThan(24.25)

  state = { ...state, feed: { ...state.feed!, status: 'ended' } }
  await expect(liveFeed.getByRole('button', { name: 'Play Live Feed feed' })).toBeDisabled()
  await expect(liveFeed.getByRole('button', { name: 'Open simulated T2 check' })).toHaveCount(0)

  state = { ...state, session_id: 'ses_unmapped_replay', replay_id: 'unmapped' }
  await expect(liveFeed.getByText('Matching CCTV replay unavailable')).toBeVisible()
  await expect(liveFeed.getByText('Replay matched to the Twin session')).not.toBeVisible()
  await expect(video).toHaveCount(0)
})

for (const { status, delayed, label } of [
  { status: 'ended', delayed: false, label: 'ended replay' },
  { status: 'playing', delayed: false, label: 'active replay' },
  { status: 'playing', delayed: true, label: 'active replay with delayed demo controls' },
] as const) {
test(`Staff tasks opens an actionable simulation from ${label} and returns to CCTV`, async ({ page }) => {
  const camera = {
    replays: [{ replay_id: 'xynese_202812', time_scale: 1.4, usable_until_s: 24.25 }],
  }
  const replay: Snapshot = {
    ...r1, ranking: { ...f1.ranking!, items: [] }, replay_id: 'xynese_202812',
    feed: { status, last_new_frame_video_s: status === 'ended' ? 33.76 : 5, playback_speed: 1 },
  }
  const restarted: Snapshot = {
    ...replay, session_id: 'ses_restart', revision: 1,
    feed: { status: 'playing', last_new_frame_video_s: 0, playback_speed: 1 },
  }
  const staffDrill: Snapshot = {
    ...f1, staff: f1.staff.filter(member => member.staff_id === 'stf_aisha'),
    tasks: f1.tasks.map(task => ({ ...task, task_type: 'readiness_check', status: 'assigned' })),
  }
  const task = staffDrill.tasks[0]
  const ackPath = `/tasks/${task.task_id}/ack`
  let state: Snapshot = { ...replay, revision: replay.revision - 1, ranking: null }
  let drillEnabled = false
  let enableDemoControls: () => void = () => {}
  const demoControlsReady = delayed ? new Promise<void>(resolve => { enableDemoControls = resolve }) : Promise.resolve()
  const posts: { path: string; body: Record<string, unknown> }[] = []
  await page.route('**/contract-api/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.replace('/contract-api', '')
    if (req.method() === 'POST') {
      posts.push({ path, body: req.postDataJSON() })
      if (path === '/demo/replay/staff-drill') {
        drillEnabled = true
        state = staffDrill
      } else if (path === '/demo/replay/restart') {
        drillEnabled = false
        state = { ...restarted, session_id: `ses_restart_${posts.length}` }
      } else if (path === ackPath) {
        state = { ...state, revision: state.revision + 1,
          tasks: state.tasks.map(item => item.task_id === task.task_id ? { ...item, status: 'acknowledged' } : item) }
      } else {
        return route.fulfill({ status: 404, json: {} })
      }
      return route.fulfill({ status: 201, json: { session_id: state.session_id, revision: state.revision } })
    }
    switch (path) {
      case '/state': return route.fulfill({ json: state })
      case '/venue': return route.fulfill({ json: { ...venue, camera } })
      case '/events': return route.fulfill({ json: { session_id: state.session_id, events: [
        { type: 'session_started', payload: { label: drillEnabled ? 'Staff drill · simulated T2 departure and readiness' : 'Recorded Xynese CCTV' } },
      ] } })
      case '/demo/replay':
        await demoControlsReady
        return route.fulfill({ json: {
          reset_enabled: true, restart_enabled: true, staff_drill_enabled: true, staff_drill_active: drillEnabled,
        } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
  await page.goto('/')
  const ranked = page.getByRole('region', { name: 'Ranked work' })
  const staff = page.getByRole('region', { name: 'Staff work' })
  await expect(ranked.getByText('Queue unavailable')).toBeVisible()
  await expect(ranked.getByText('Operator review', { exact: true })).toBeVisible()
  state = replay
  await expect(ranked.getByText('No pending tasks')).toBeVisible()
  await ranked.getByRole('button', { name: 'Inspect CCTV replay' }).click()
  await expect(page.getByRole('region', { name: 'Live Feed', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Twin', exact: true }).click()
  await expect(page.getByText('Replay session · Recorded Xynese CCTV')).toBeVisible()
  if (delayed) {
    await page.getByRole('button', { name: 'Staff tasks', exact: true }).click()
    await expect(staff.getByText('No committed staff tasks')).toBeVisible()
    enableDemoControls()
  }
  await expect(page.getByRole('button', { name: 'Reset replay' })).toBeVisible()
  const confirmation = page.waitForEvent('dialog')
  const resetClick = page.getByRole('button', { name: 'Reset replay' }).click()
  const resetDialog = await confirmation
  expect(resetDialog.message()).toContain('Clear the demo database')
  await resetDialog.dismiss()
  await resetClick
  expect(posts).toHaveLength(0)
  if (delayed) {
    await staff.getByRole('button', { name: 'Open simulated T2 check' }).click()
  } else {
    await page.getByRole('button', { name: 'Staff tasks · simulation', exact: true }).click()
  }
  await expect(page.getByText('Fixture session · Staff drill · simulated T2 departure and readiness')).toBeVisible()
  const card = staff.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Check readiness · T2' }) })
  await expect(card).toBeVisible()
  await expect(card.getByText('Assigned to Aisha', { exact: false })).toBeVisible()
  await card.getByRole('button', { name: 'Acknowledge' }).click()
  await expect(card.getByText('Acknowledged', { exact: true })).toBeVisible()
  await expect(ranked).not.toBeVisible()
  await page.getByRole('button', { name: 'Return to CCTV' }).click()
  await expect(page.getByText('Replay session · Recorded Xynese CCTV')).toBeVisible()
  await expect(staff).not.toBeVisible()
  await expect.poll(() => page.locator('video').evaluate(player => player.paused)).toBe(false)

  const returnedSession = state.session_id
  state = { ...replay, session_id: returnedSession, feed: { ...replay.feed!, status: 'ended' } }
  await expect(page.getByRole('region', { name: 'Restaurant floor' }).getByText('Replay feed · ended')).toBeVisible()
  await page.getByRole('button', { name: 'Play Twin feed' }).click()
  await expect.poll(() => posts.length).toBe(4)
  expect(posts).toEqual([
    { path: '/demo/replay/staff-drill', body: { session_id: replay.session_id, command_id: expect.stringMatching(/^cmd_/) } },
    { path: ackPath, body: { session_id: staffDrill.session_id, staff_id: task.assignee_staff_id, command_id: expect.stringMatching(/^cmd_/) } },
    { path: '/demo/replay/restart', body: { session_id: staffDrill.session_id, command_id: expect.stringMatching(/^cmd_/) } },
    { path: '/demo/replay/restart', body: { session_id: returnedSession, command_id: expect.stringMatching(/^cmd_/) } },
  ])
})
}
