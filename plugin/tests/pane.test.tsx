import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'conductor',
  component: 'Pane',
  requestId: 'conductor',
  props: {
    title: 'Conductor',
    isFocused: true,
    bodyColumns: 90,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const SNAP = {
  at: '11:50:00',
  pr_scan_at: '11:49:30',
  panes: [
    { n: 1, surface: 'surface:9', title: 'api: auth refactor', session_id: 'abcdef123456', cwd: '/x',
      state: 'prompt', kind: 'bash', what: 'git push origin main', decision: 'ask',
      reason: 'matches deny pattern' },
    { n: 2, surface: 'surface:7', title: 'web: landing page', session_id: null, cwd: null, state: 'busy' },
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
    return next(e)
  })
}

test('the pane shows what needs you, the sessions and the PRs', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /Needs you/ }))?.text).toContain('1')
    expect(await ui.find({ type: 'Text', text: /git push origin main/ })).toBeDefined()
    expect(await ui.find({ key: 'approve-surface:9' })).toBeDefined()
    expect(await ui.find({ key: 'deny-surface:9' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /web: landing page/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /app#12/ })).toBeDefined()
    await ui.unmount()
  }
})

test('pressing Approve runs conductor approve on that pane', async ($, on) => {
  seed(on, true)
  const ran: string[][] = []
  on('process.run', (_: unknown, e: any) => {
    ran.push([...(e.argv ?? e)])
    return { value: { exitCode: 0, stdout: '{}', stderr: '' } }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'approve-surface:9' })
  expect(ran.some(a => a[0] === 'conductor' && a[1] === 'approve' && a[2] === 'surface:9')).toBe(true)
  await ui.unmount()
})
