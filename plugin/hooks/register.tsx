import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { FeedItem, Pane, PullRequest, Prefs, Snapshot } from '../types'

// The dashboard is a view over the `conductor` CLI (github.com/TCYTseven/claude-conductor):
// every few seconds it runs `conductor tick`, which reads each cmux pane, approves
// prompts its policy calls safe, and checks/merges the PRs live sessions shipped.
const BIN = 'conductor'
const PANE = 'conductor'
const TICK_MS = 4000

const snap = atom({ plugin: 'conductor', key: 'snap' } as const, null, { shape: 'snap-1' })
const feed = atom({ plugin: 'conductor', key: 'feed' } as const, [], { shape: 'feed-1' })
const settings = atom(
  { plugin: 'conductor', key: 'prefs' } as const,
  { autopilot: true, autoMerge: true, isRunning: false },
  { shape: 'settings-1' },
)

const STATE_GLYPH: Record<Pane['state'], string> = {
  prompt: '◆',
  busy: '◐',
  idle: '○',
  shell: '▫',
  unknown: '?',
}
const STATE_COLOR: Record<Pane['state'], string> = {
  prompt: 'permission',
  busy: 'claude',
  idle: 'subtle',
  shell: 'inactive',
  unknown: 'inactive',
}
const WAIT_LOOK = { glyph: '…', color: 'warning', label: 'waiting' }
const PR_LOOK: Record<string, { glyph: string; color: string; label: string }> = {
  merged: { glyph: '✓', color: 'merged', label: 'merged' },
  merge: { glyph: '↑', color: 'success', label: 'ready' },
  wait: { glyph: '…', color: 'warning', label: 'waiting' },
  fix: { glyph: '✗', color: 'error', label: 'needs fix' },
  'merge-failed': { glyph: '✗', color: 'error', label: 'merge failed' },
  skip: { glyph: '–', color: 'inactive', label: 'skipped' },
  closed: { glyph: '–', color: 'inactive', label: 'closed' },
  error: { glyph: '!', color: 'error', label: 'error' },
}

let timer: { cancel: () => void } | undefined
let isTicking = false
const told = new Set<string>()

function clock(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function cut(text: string, n: number): string {
  const s = (text ?? '').replace(/\s+/g, ' ').trim()
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`
}

async function log($: EngineInterface, kind: string, text: string) {
  const item: FeedItem = { at: clock(), kind, text }
  await update($, feed, list => [...list, item].slice(-60))
}

async function tick($: EngineInterface, forcePrs = false) {
  if (isTicking) return
  isTicking = true
  try {
    const s: Prefs = await read($, settings)
    const argv = [BIN, 'tick', '--prs']
    if (s.autopilot) argv.push('--auto')
    if (s.autoMerge) argv.push('--merge')
    if (forcePrs) argv.push('--force-prs')
    const ran = await $.process.run(argv, { timeoutMs: 180000 })
    if (ran.exitCode !== 0) {
      const why = cut(ran.stderr || ran.stdout || `exit ${ran.exitCode}`, 160)
      await update($, snap, old => ({
        ...(old ?? { at: clock(), panes: [], prs: [], pr_scan_at: null }),
        error: why,
      }))
      return
    }
    const data = JSON.parse(ran.stdout)
    const next: Snapshot = {
      at: data.at,
      panes: data.panes ?? [],
      prs: data.prs ?? [],
      pr_scan_at: data.pr_scan_at ?? null,
    }
    await update($, snap, () => next)
    for (const ev of data.events ?? []) {
      await log($, ev.kind, ev.text)
      if (ev.kind === 'merged') $.ui.toast(ev.text)
    }
    // A prompt the policy won't approve: tell the person once.
    for (const p of next.panes) {
      if (p.state !== 'prompt' || p.decision === 'approved') continue
      const key = `${p.surface}|${p.what}`
      if (told.has(key)) continue
      told.add(key)
      const text = `${cut(p.title, 30)} wants: ${cut(p.what ?? '', 60)}`
      await log($, 'needs-you', text)
      const sent = await $.ui.notify(text, { title: 'Conductor: needs you' })
      if (!sent.isSent) $.ui.toast(text)
    }
  } catch (err) {
    await update($, snap, old => ({
      ...(old ?? { at: clock(), panes: [], prs: [], pr_scan_at: null }),
      error: cut(String(err), 160),
    })).catch(() => undefined)
  } finally {
    isTicking = false
  }
}

function start($: EngineInterface) {
  timer?.cancel()
  timer = $.clock.every(TICK_MS, () => tick($).catch(() => undefined))
}

async function openDashboard($: EngineInterface) {
  await update($, settings, s => ({ ...s, isRunning: true }))
  const stored = (await $.store.get('settings')) as Partial<Prefs> | undefined
  if (stored) {
    await update($, settings, s => ({
      ...s,
      autopilot: stored.autopilot ?? s.autopilot,
      autoMerge: stored.autoMerge ?? s.autoMerge,
    }))
  }
  await $.ui.open({ id: PANE, title: 'Conductor' })
  start($)
  void tick($, true)
}

async function setSetting($: EngineInterface, change: Partial<Prefs>, note: string) {
  await update($, settings, s => ({ ...s, ...change }))
  const s: Prefs = await read($, settings)
  await $.store.set('settings', { autopilot: s.autopilot, autoMerge: s.autoMerge })
  await log($, 'setting', note)
}

async function act($: EngineInterface, argv: string[], note: string) {
  const ran = await $.process.run([BIN, ...argv], { timeoutMs: 60000 })
  await log($, ran.exitCode === 0 ? 'manual' : 'error',
    ran.exitCode === 0 ? note : cut(ran.stderr || ran.stdout, 120))
  void tick($).catch(() => undefined)
}


export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'conduct',
      description: 'Open the Conductor dashboard: every session, prompts that need you, PRs it merges',
    })
    await $.tool.register({
      name: 'open_dashboard',
      description:
        'Open the Conductor dashboard pane beside the chat. It lists every Claude Code session in cmux and what each is doing, approves permission prompts its safety policy calls safe, shows the ones that need the user, and merges the pull requests live sessions shipped once their checks pass. Call this when the user asks to open conductor, the dashboard, or to see/watch all their sessions.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    // A reload keeps the dashboard's state but not its timer: pick it back up.
    const s: Prefs = await read($, settings)
    if (s.isRunning) start($)
    return next(e)
  })

  on('command.run', { command: 'conduct' }, async $ => {
    await openDashboard($)
    return { text: 'Conductor dashboard opened.' }
  })

  on('tool.run', { tool: 'mcp__conductor__open_dashboard' }, async $ => {
    await openDashboard($)
    return { result: 'The Conductor dashboard is open in a pane beside the chat. It refreshes every few seconds.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const data: Snapshot | null = await read($, snap)
    const items: FeedItem[] = await read($, feed)
    const s: Prefs = await read($, settings)
    const width = e.viewport?.columns ?? 80
    const rows = e.viewport?.rows ?? 30
    const titleW = Math.max(16, Math.min(44, width - 30))

    const panes = data?.panes ?? []
    const waiting = panes.filter(p => p.state === 'prompt' && p.decision !== 'approved')
    const prs: PullRequest[] = data?.prs ?? []
    const openPrs = prs.filter(p => !['merged', 'closed'].includes(p.action))
    const donePrs = prs.filter(p => ['merged', 'closed'].includes(p.action))
    const used = 6 + waiting.length * 3 + panes.length + Math.min(prs.length, 8) + 6
    const feedRoom = Math.max(3, rows - used)

    return (
      <Box flexDirection="column" paddingX={1} gap={1}>
        <Box flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold>Conductor</Text>
            <Text dimColor>
              {data ? `updated ${data.at}` : 'starting…'}
            </Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            <Button
              key="autopilot"
              hotkey="a"
              plain
              onPress={() =>
                setSetting($, { autopilot: !s.autopilot },
                  `Autopilot ${s.autopilot ? 'off: every prompt waits for you' : 'on: safe prompts are approved'}`)
              }
            >
              <Text color={s.autopilot ? 'success' : 'inactive'}>
                {s.autopilot ? '● autopilot' : '○ autopilot off'}
              </Text>
            </Button>
            <Button
              key="automerge"
              hotkey="m"
              plain
              onPress={() =>
                setSetting($, { autoMerge: !s.autoMerge },
                  `Auto-merge ${s.autoMerge ? 'off' : 'on: ready PRs from your sessions merge'}`)
              }
            >
              <Text color={s.autoMerge ? 'success' : 'inactive'}>
                {s.autoMerge ? '● auto-merge' : '○ auto-merge off'}
              </Text>
            </Button>
            <Button key="refresh" hotkey="r" plain dimColor onPress={() => tick($, true)}>
              refresh
            </Button>
          </Box>
          {data?.error && <Text color="error">{cut(data.error, width - 4)}</Text>}
        </Box>

        {waiting.length > 0 && (
          <Box flexDirection="column" borderStyle="round" borderColor="permission" paddingX={1}>
            <Text bold color="permission">
              Needs you · {waiting.length}
            </Text>
            {waiting.map((p, i) => (
              <Box key={`w-${p.surface}`} flexDirection="column">
                <Text>
                  {cut(p.title, titleW)} <Text dimColor>· {p.kind}</Text>
                </Text>
                <Text color="text">  {cut(p.what ?? '', width - 8)}</Text>
                <Box flexDirection="row" gap={1}>
                  <Button
                    key={`approve-${p.surface}`}
                    hotkey={i === 0 ? 'y' : undefined}
                    variant="primary"
                    onPress={() => act($, ['approve', p.surface], `Approved in ${cut(p.title, 24)}: ${cut(p.what ?? '', 50)}`)}
                  >
                    Approve
                  </Button>
                  <Button
                    key={`deny-${p.surface}`}
                    hotkey={i === 0 ? 'n' : undefined}
                    onPress={() => act($, ['deny', p.surface], `Denied in ${cut(p.title, 24)}: ${cut(p.what ?? '', 50)}`)}
                  >
                    Deny
                  </Button>
                  <Text dimColor>{cut(p.reason ?? '', Math.max(10, width - 30))}</Text>
                </Box>
              </Box>
            ))}
          </Box>
        )}

        <Box flexDirection="column">
          <Text bold>Sessions</Text>
          {panes.length === 0 && <Text dimColor>{data ? 'No other panes in cmux.' : 'Reading panes…'}</Text>}
          {panes.map(p => (
            <Text key={`s-${p.surface}`}>
              <Text color={STATE_COLOR[p.state]}>
                {STATE_GLYPH[p.state]} {p.state.padEnd(6)}
              </Text>{' '}
              {cut(p.title, titleW)}
              {p.session_id ? <Text dimColor> {p.session_id.slice(0, 8)}</Text> : ''}
            </Text>
          ))}
        </Box>

        <Box flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold>Pull requests from these sessions</Text>
            <Text dimColor>{data?.pr_scan_at ? `checked ${data.pr_scan_at}` : ''}</Text>
          </Box>
          {prs.length === 0 && <Text dimColor>None yet. PRs your sessions open show up here.</Text>}
          {[...openPrs, ...donePrs].slice(0, 8).map(pr => {
            const look = PR_LOOK[pr.action] ?? WAIT_LOOK
            return (
              <Text key={`pr-${pr.repo}-${pr.number}`} dimColor={pr.action === 'merged' || pr.action === 'closed'}>
                <Text color={look.color}>{look.glyph}</Text> {cut(`${pr.repo.split('/')[1]}#${pr.number}`, 26)}{' '}
                {cut(pr.title, Math.max(10, width - 52))}{' '}
                <Text color={look.color}>{pr.action === 'merged' || pr.action === 'closed' ? look.label : cut(pr.reason, 40)}</Text>
              </Text>
            )
          })}
          {prs.length > 8 && <Text dimColor>+{prs.length - 8} more</Text>}
        </Box>

        <Box flexDirection="column">
          <Text bold>Activity</Text>
          {items.length === 0 && <Text dimColor>Nothing yet.</Text>}
          {items.slice(-feedRoom).map((it, i) => (
            <Text key={`f-${i}-${it.at}`} dimColor={it.kind === 'setting'}>
              <Text dimColor>{it.at}</Text>{' '}
              <Text color={it.kind === 'needs-you' ? 'permission' : it.kind === 'merged' ? 'merged' : it.kind === 'error' || it.kind === 'merge-failed' ? 'error' : 'text'}>
                {cut(it.text, width - 10)}
              </Text>
            </Text>
          ))}
        </Box>
        <Text dimColor>a autopilot · m auto-merge · r refresh · y/n answer the top prompt</Text>
      </Box>
    )
  })
}
