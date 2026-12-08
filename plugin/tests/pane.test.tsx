import { expect, test } from 'claude-code/testing'

const ROW = 'dash-test'
const PLACED = {
  plugin: 'conductor',
  component: 'Placed',
  requestId: 'r1',
  viewport: { columns: 120, rows: 40 },
  props: { id: ROW, plugin: 'conductor' },
} as const

const SNAP = {
  at: '11:50:00',
  pr_scan_at: '11:49:30',
  panes: [
    { n: 1, surface: 'surface:9', title: 'api: auth refactor', session_id: 'abcdef123456', cwd: '/x/api',
      state: 'prompt', kind: 'bash', what: 'git push origin main', decision: 'ask',
      reason: 'matches deny pattern' },
    { n: 2, surface: 'surface:7', title: 'web: landing page', session_id: null, cwd: null, state: 'busy' },
    { n: 3, surface: 'surface:5', title: '…/Documents/Code/hackILL', session_id: null, cwd: null, state: 'shell' },
  ],
  prs: [
    { repo: 'me/app', number: 12, title: 'Add login', action: 'wait', reason: 'checks running' },
    { repo: 'me/app', number: 11, title: 'Fix header', action: 'merged', reason: 'merged by conductor' },
  ],
}

// once: serve the snapshot to the first read only, so later writes land in the test's own store
function seed(on: any, once = false) {
  let isSeeded = false
  on('state.get', (_: unknown, e: any, next: any) => {
    const key = e?.ref?.key ?? e?.key
    if (key === 'snap' && !(once && isSeeded)) {
      isSeeded = true
      return { value: { value: { shape: 'snap-1', value: SNAP }, version: 1 } }
    }
    if (key === 'row') return { value: { value: { shape: 'row-1', value: ROW }, version: 1 } }
    return next(e)
  })
}

test('the dashboard shows what needs you, the sessions and the PRs in plain words', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PLACED, surface })
    expect(await ui.find({ type: 'Text', text: /1 session is waiting for your OK/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /git push origin main/ })).toBeDefined()
    expect(await ui.find({ key: 'approve-surface:9' })).toBeDefined()
    expect(await ui.find({ key: 'deny-surface:9' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /web: landing page/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /hackILL/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Working/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Add login/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Orchestrator$/ })).toBeDefined()
    expect(await ui.find({ key: 'toggle-merge' })).toBeDefined()
    expect(await ui.find({ key: 'toggle-commit' })).toBeDefined()
    expect(await ui.find({ key: 'card-surface:7' })).toBeDefined()
    expect(await ui.find({ key: 'step-checking' })).toBeDefined()
    await ui.unmount()
  }
})

test('an older dashboard block folds to one line', async ($, on) => {
  seed(on)
  const ui = await $.ui.mount({ ...PLACED, surface: 'terminal', props: { id: 'dash-old', plugin: 'conductor' } })
  expect(await ui.find({ type: 'Text', text: /moved further down/ })).toBeDefined()
  await ui.unmount()
})

test('pressing Allow runs conductor approve on that session', async ($, on) => {
  seed(on, true)
  const ran: string[][] = []
  on('process.run', (_: unknown, e: any) => {
    ran.push([...(e.argv ?? e)])
    return { value: { exitCode: 0, stdout: '{}', stderr: '' } } as any
  })
  const ui = await $.ui.mount({ ...PLACED, surface: 'terminal' })
  await ui.press({ key: 'approve-surface:9' })
  expect(ran.some(a => a[0] === 'conductor' && a[1] === 'approve' && a[2] === 'surface:9')).toBe(true)
  await ui.unmount()
})

test('clicking a session card jumps to it', async ($, on) => {
  seed(on, true)
  const ran: string[][] = []
  on('process.run', (_: unknown, e: any) => {
    ran.push([...(e.argv ?? e)])
    return { value: { exitCode: 0, stdout: '{}', stderr: '' } } as any
  })
  const ui = await $.ui.mount({ ...PLACED, surface: 'terminal' })
  await ui.press({ key: 'card-surface:7' })
  expect(ran.some(a => a[0] === 'conductor' && a[1] === 'show' && a[2] === 'surface:7')).toBe(true)
  await ui.unmount()
})
