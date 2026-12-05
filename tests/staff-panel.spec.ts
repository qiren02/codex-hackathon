import { expect, test, type Page } from '@playwright/test'
import type { StaffActionableEvent, StaffCommand, StaffCommandResult, StaffPanelProps, StaffTask } from '../src/StaffPanel'

const assignment: StaffTask = {
  id: 'tsk_01',
  incidentId: 'inc_01',
  tableId: 'tbl_02',
  tableLabel: 'T2',
  assigneeStaffId: 'stf_aisha',
  type: 'readiness_check',
  status: 'assigned',
  reason: 'Guests may have left the table.',
  physicalOutcome: { status: 'pending' },
}

type Snapshot = Pick<StaffPanelProps, 'sessionId' | 'revision' | 'refreshVersion' | 'staff' | 'tasks'>
const initial: Snapshot = {
  sessionId: 'ses_fixture',
  revision: 12,
  staff: [{ id: 'stf_aisha', name: 'Aisha', role: 'server', checkedIn: true }],
  tasks: [],
}

declare global {
  interface Window {
    staffHarness: {
      show(snapshot: Snapshot, hidden?: boolean, readOnly?: boolean): void
      commands: StaffCommand[]
      actionable: StaffActionableEvent[]
      finish(result: StaffCommandResult): void
    }
  }
}

async function openHarness(page: Page) {
  await page.route('**/staff-test', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><main id="staff-test"></main>',
  }))
  await page.goto('/staff-test')
  await page.evaluate(async () => {
    const reactPath = '/@id/react'
    const rendererPath = '/@id/react-dom/client'
    const panelPath = '/src/StaffPanel.tsx'
    const [{ default: React }, { default: renderer }, { StaffPanel }] = await Promise.all([
      import(reactPath),
      import(rendererPath),
      import(panelPath),
    ])
    const host = document.getElementById('staff-test')!
    const root = renderer.createRoot(host)
    const commands: StaffCommand[] = []
    const actionable: StaffActionableEvent[] = []
    let finish: (result: StaffCommandResult) => void
    const sendCommand = (command: StaffCommand) => {
      commands.push(command)
      return new Promise<StaffCommandResult>(resolve => { finish = resolve })
    }
    window.staffHarness = {
      show(snapshot, hidden = false, readOnly = false) {
        host.hidden = hidden
        root.render(React.createElement(StaffPanel, {
          ...snapshot,
          sendCommand: readOnly ? undefined : sendCommand,
          onActionable: (event: StaffActionableEvent) => actionable.push(event),
        }))
      },
      commands,
      actionable,
      finish(result) { finish(result) },
    }
  })
}

test('reports the first visible actionable committed assignment with task and incident IDs', async ({ page }) => {
  await openHarness(page)
  await page.evaluate(snapshot => window.staffHarness.show(snapshot), initial)
  await expect(page.getByText('No committed staff tasks')).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(0)
  expect(await page.evaluate(() => window.staffHarness.actionable)).toEqual([])

  const committed = { ...initial, revision: 13, tasks: [assignment] }
  await page.evaluate(snapshot => window.staffHarness.show(snapshot, true), committed)
  await expect(page.getByRole('button', { name: 'Acknowledge', includeHidden: true })).toBeHidden()
  expect(await page.evaluate(() => window.staffHarness.actionable)).toEqual([])
  await page.evaluate(snapshot => window.staffHarness.show(snapshot, false, true), committed)
  await expect(page.getByText('Check readiness · T2')).toBeVisible()
  expect(await page.evaluate(() => window.staffHarness.actionable)).toEqual([])

  const before = Date.now()
  await page.evaluate(snapshot => window.staffHarness.show(snapshot), committed)
  await expect(page.getByRole('button', { name: 'Acknowledge' })).toBeEnabled()
  await expect(page.getByText('Guests may have left the table.')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.staffHarness.actionable)).toHaveLength(1)
  const [delivery] = await page.evaluate(() => window.staffHarness.actionable)
  expect(delivery).toMatchObject({
    sessionId: 'ses_fixture',
    revision: 13,
    taskId: 'tsk_01',
    staffId: 'stf_aisha',
    incidentId: 'inc_01',
  })
  expect(Date.parse(delivery.renderedAt)).toBe(delivery.renderedAtMs)
  expect(delivery.renderedAtMs).toBeGreaterThanOrEqual(before)

  await page.evaluate(snapshot => window.staffHarness.show(snapshot), { ...committed, revision: 14 })
  await expect(page.getByRole('button', { name: 'Acknowledge' })).toBeEnabled()
  expect(await page.evaluate(() => window.staffHarness.actionable)).toHaveLength(1)
})

test('commands lock while pending and only committed snapshots advance task and physical outcome', async ({ page }) => {
  await openHarness(page)
  const committed = { ...initial, tasks: [assignment], staff: [
    ...initial.staff, { id: 'stf_ben', name: 'Ben', role: 'server', checkedIn: true },
  ] }
  await page.evaluate(snapshot => window.staffHarness.show(snapshot), committed)
  const ack = page.getByRole('button', { name: 'Acknowledge' })
  await ack.click()
  await expect(ack).toBeDisabled()
  await expect(page.getByRole('status')).toContainText('Sending')
  expect(await page.evaluate(() => window.staffHarness.commands)).toEqual([
    { type: 'ack', staffId: 'stf_aisha', taskId: 'tsk_01', sessionId: 'ses_fixture' },
  ])

  await page.evaluate(() => window.staffHarness.finish({ status: 'accepted' }))
  await expect(page.getByRole('status')).toContainText('Awaiting updated task snapshot')
  await expect(ack).toBeDisabled()
  await expect(page.getByText('Assigned', { exact: true })).toBeVisible()
  await page.getByLabel('Server').selectOption('stf_ben')
  await expect(ack).toHaveCount(0)
  await page.getByLabel('Server').selectOption('stf_aisha')
  await expect(ack).toBeDisabled()
  expect(await page.evaluate(() => window.staffHarness.commands.length)).toBe(1)

  const acknowledged: StaffTask = { ...assignment, status: 'acknowledged' }
  await page.evaluate(snapshot => window.staffHarness.show(snapshot), {
    ...committed,
    revision: 13,
    tasks: [acknowledged],
  })
  const report = page.getByRole('button', { name: 'Report table ready' })
  await report.click()
  await expect(report).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Report table not ready' })).toBeDisabled()
  await page.evaluate(() => window.staffHarness.finish({ status: 'rejected', reason: 'Session ended' }))
  await expect(page.getByRole('status')).toContainText('Session ended')
  await expect(report).toBeEnabled()

  await report.click()
  await page.evaluate(() => window.staffHarness.finish({ status: 'unconfirmed' }))
  await expect(page.getByRole('status')).toContainText('Unconfirmed')
  await expect(page.getByText('Acknowledged', { exact: true })).toBeVisible()
  await expect(report).toBeDisabled()
  expect(await page.evaluate(() => window.staffHarness.commands.length)).toBe(3)
  await page.evaluate(snapshot => window.staffHarness.show(snapshot), {
    ...committed, revision: 13, refreshVersion: 14, tasks: [acknowledged],
  })
  await expect(report).toBeEnabled()
  expect(await page.evaluate(() => window.staffHarness.commands.at(-1))).toEqual({
    type: 'report-done',
    outcome: 'table_ready',
    staffId: 'stf_aisha',
    taskId: 'tsk_01',
    sessionId: 'ses_fixture',
  })

  const reported: StaffTask = { ...acknowledged, status: 'completed', reportedOutcome: 'table_ready' }
  await page.evaluate(snapshot => window.staffHarness.show(snapshot), {
    ...committed,
    revision: 14,
    tasks: [reported],
  })
  await expect(page.getByText('Completed', { exact: true })).toBeVisible()
  await expect(page.getByText('Table ready', { exact: true })).toBeVisible()
  await expect(page.getByText('Awaiting evidence', { exact: true })).toBeVisible()
  await expect(report).toHaveCount(0)

  await page.evaluate(snapshot => window.staffHarness.show(snapshot), {
    ...committed,
    revision: 15,
    tasks: [{ ...reported, physicalOutcome: { status: 'resolved', provenance: 'simulation' } }],
  })
  await expect(page.getByText('Simulated outcome', { exact: false })).toBeVisible()
  await expect(page.getByText('Completed', { exact: true })).toBeVisible()
})
