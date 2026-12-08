import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { FeedItem, Pane, PullRequest, Prefs, Snapshot } from '../types'

// The dashboard is a view over the `conductor` CLI (github.com/TCYTseven/claude-conductor):
// every few seconds it runs `conductor tick`, which reads each cmux pane, approves
// prompts its policy calls safe, and checks/merges the PRs live sessions shipped.
//
// It draws as a full-width block in the conversation (`$.ui.place`), not a side pane:
// run /conductor-dashboard first thing and it sits right under the Claude Code header.
const BIN = 'conductor'
const COMMAND = 'conductor-dashboard'
const TICK_MS = 4000

const snap = atom({ plugin: 'conductor', key: 'snap' } as const, null, { shape: 'snap-1' })
const feed = atom({ plugin: 'conductor', key: 'feed' } as const, [], { shape: 'feed-1' })
const settings = atom(
  { plugin: 'conductor', key: 'prefs' } as const,
  { autopilot: true, autoMerge: true, isRunning: false },
  { shape: 'settings-1' },
)
// The id of the dashboard block now in the conversation; older blocks fold to one line.
const row = atom({ plugin: 'conductor', key: 'row' } as const, null, { shape: 'row-1' })

// Plain words for what each session is doing.
const SESSION_LOOK: Record<Pane['state'], { dot: string; color: string; label: string }> = {
  prompt: { dot: '●', color: 'permission', label: 'Needs your OK' },
  busy: { dot: '●', color: 'claude', label: 'Working' },
  idle: { dot: '○', color: 'success', label: 'Done, waiting' },
  shell: { dot: '○', color: 'inactive', label: 'Plain terminal' },
  unknown: { dot: '○', color: 'inactive', label: "Can't tell" },
}

// Each PR sits at one step of: checking → ready → merged (or stuck).
type Stage = 'checking' | 'ready' | 'stuck' | 'merged' | 'closed'
function stageOf(pr: PullRequest): Stage {
  switch (pr.action) {
    case 'merged':
      return 'merged'
    case 'merge':
      return 'ready'
    case 'fix':
    case 'merge-failed':
    case 'error':
      return 'stuck'
    case 'closed':
    case 'skip':
      return 'closed'
    default:
      return 'checking'
  }
}
const STAGE_LOOK: Record<Stage, { glyph: string; color: string; label: string }> = {
  checking: { glyph: '◌', color: 'warning', label: 'Checks running' },
  ready: { glyph: '↑', color: 'success', label: 'Ready to merge' },
  stuck: { glyph: '✗', color: 'error', label: 'Needs a fix' },
  merged: { glyph: '✓', color: 'merged', label: 'Merged' },
  closed: { glyph: '–', color: 'inactive', label: 'Closed' },
}
const STAGE_RANK: Record<Stage, number> = { stuck: 0, ready: 1, checking: 2, merged: 3, closed: 4 }
const STATE_RANK: Record<Pane['state'], number> = { prompt: 0, busy: 1, idle: 2, unknown: 3, shell: 4 }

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
  if (n <= 1) return ''
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`
}

// "LoopPlate multi-provider vault sign-in" stays; "…/Documents/Code/hackILL" becomes "hackILL".
function sessionName(p: Pane): string {
  const t = (p.title ?? '').trim()
  if (t.includes('/')) return t.split('/').filter(Boolean).pop() ?? t
  return t || 'Untitled session'
}

function project(p: Pane): string {
  return p.cwd ? (p.cwd.split('/').filter(Boolean).pop() ?? '') : ''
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
      const text = `${cut(sessionName(p), 30)} wants to: ${cut(p.what ?? '', 60)}`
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

async function loadSettings($: EngineInterface) {
  const stored = (await $.store.get('settings')) as Partial<Prefs> | undefined
  if (!stored) return
  await update($, settings, s => ({
    ...s,
    autopilot: stored.autopilot ?? s.autopilot,
    autoMerge: stored.autoMerge ?? s.autoMerge,
  }))
}

async function saveSettings($: EngineInterface, change: Partial<Prefs>) {
  await update($, settings, s => ({ ...s, ...change }))
  const s: Prefs = await read($, settings)
  await $.store.set('settings', { autopilot: s.autopilot, autoMerge: s.autoMerge })
}

async function openDashboard($: EngineInterface) {
  await loadSettings($)
  await update($, settings, s => ({ ...s, isRunning: true }))
  const id = `dash-${Date.now().toString(36)}`
  await update($, row, () => id)
  await $.ui.place({ id })
  start($)
  void tick($, true)
}

const YES = 'Yes'
const NO = 'No'

async function askSettings($: EngineInterface): Promise<string> {
  await loadSettings($)
  const s: Prefs = await read($, settings)
  const merge = await $.ui.ask(
    'Merge the pull requests your sessions open, once every check passes?',
    { header: 'Auto-merge', options: [YES, NO] },
  )
  const approve = await $.ui.ask(
    'Allow safe permission prompts for you (tests, reads, builds)? Risky ones always come to you.',
    { header: 'Auto-allow', options: [YES, NO] },
  )
  const autoMerge = merge === NO ? false : merge === YES ? true : s.autoMerge
  const autopilot = approve === NO ? false : approve === YES ? true : s.autopilot
  await saveSettings($, { autoMerge, autopilot })
  await log($, 'setting', `Settings: auto-merge ${autoMerge ? 'on' : 'off'}, auto-allow ${autopilot ? 'on' : 'off'}`)
  return `Saved. Auto-merge PRs: ${autoMerge ? 'yes' : 'no'}. Allow safe prompts for you: ${autopilot ? 'yes' : 'no'}.`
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
      name: COMMAND,
      description: 'Open the Conductor dashboard of all your sessions. Add "settings" to choose auto-merge and auto-allow.',
    })
    await $.tool.register({
      name: 'open_dashboard',
      description:
        'Open the Conductor dashboard in the conversation. It shows every Claude Code session in cmux and what each is doing, approves permission prompts its safety policy calls safe, shows the ones that need the user, and merges the pull requests live sessions shipped once their checks pass. Call this when the user asks to open conductor, the dashboard, or to see/watch all their sessions.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    // A reload keeps the dashboard's state but not its timer: pick it back up.
    const s: Prefs = await read($, settings)
    if (s.isRunning) start($)
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'settings' || arg === 'setting' || arg === 'config') {
      try {
        return { text: await askSettings($) }
      } catch {
        return { text: 'Settings unchanged.' }
      }
    }
    if (arg === 'stop' || arg === 'close') {
      timer?.cancel()
      timer = undefined
      await update($, settings, s => ({ ...s, isRunning: false }))
      await update($, row, () => null)
      return { text: 'Conductor stopped. Nothing is allowed or merged until you open it again.' }
    }
    await openDashboard($)
    return { text: `Conductor is on. Change what it does with /${COMMAND} settings.` }
  })

  on('tool.run', { tool: 'mcp__conductor__open_dashboard' }, async $ => {
    await openDashboard($)
    return { result: `The Conductor dashboard is open in the conversation and refreshes every few seconds. The user can change auto-merge and auto-allow with /${COMMAND} settings.` }
  })

  on('ui.render', { component: 'Placed' }, async ($, e, next) => {
    if (e.props.plugin !== 'conductor') return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const current: string | null = await read($, row)
    if (e.props.id !== current) {
      return <Text dimColor>Conductor dashboard (closed or moved further down)</Text>
    }

    const data: Snapshot | null = await read($, snap)
    const items: FeedItem[] = await read($, feed)
    const s: Prefs = await read($, settings)
    const W = Math.max(40, (e.viewport?.columns ?? 100) - 2)
    const inner = W - 4

    const panes = data?.panes ?? []
    const claudes = panes.filter(p => p.state !== 'shell')
    const waiting = panes.filter(p => p.state === 'prompt' && p.decision !== 'approved')
    const working = panes.filter(p => p.state === 'busy')
    const prs: PullRequest[] = data?.prs ?? []
    const count = (st: Stage) => prs.filter(p => stageOf(p) === st).length

    // at-a-glance tiles
    const tiles = [
      { n: claudes.length, label: 'sessions', color: 'text' },
      { n: working.length, label: 'working', color: 'claude' },
      { n: waiting.length, label: 'need you', color: waiting.length ? 'permission' : 'inactive' },
      { n: count('merged'), label: 'PRs merged', color: 'merged' },
    ]
    const tileW = Math.max(12, Math.floor((inner - 3) / 4))

    // session cards, up to four across
    const perRow = Math.max(1, Math.min(4, Math.floor(inner / 30)))
    const cardW = Math.floor((inner - (perRow - 1)) / perRow)
    const cards = [...panes].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state])

    // PR flow: checking ──▶ ready ──▶ merged
    const steps: { st: Stage; label: string }[] = [
      { st: 'checking', label: 'Checking' },
      { st: 'ready', label: 'Ready' },
      { st: 'merged', label: 'Merged' },
    ]
    const stepW = Math.max(10, Math.min(18, Math.floor((inner - 20) / 4)))
    const shownPrs = [...prs].sort((a, b) => STAGE_RANK[stageOf(a)] - STAGE_RANK[stageOf(b)]).slice(0, 6)

    const stepBox = (step: { st: Stage; label: string }) => {
      const look = STAGE_LOOK[step.st]
      const n = count(step.st)
      return (
        <Box key={`step-${step.st}`} borderStyle="round" borderColor={n ? look.color : undefined} borderDimColor={!n}
          flexDirection="column" alignItems="center" width={stepW}>
          <Text bold color={n ? look.color : 'inactive'}>{String(n)}</Text>
          <Text dimColor={!n}>{step.label}</Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1} width={W} gap={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text>
            <Text bold color="claude">Conductor</Text>
            <Text dimColor>  all your Claude sessions in one place</Text>
          </Text>
          <Text dimColor>{data ? `updated ${data.at}` : 'looking for sessions…'}</Text>
        </Box>

        {data?.error && (
          <Box borderStyle="round" borderColor="error" paddingX={1}>
            <Text color="error">Couldn't read your sessions: {cut(data.error, inner - 30)}</Text>
          </Box>
        )}

        <Box flexDirection="row" gap={1}>
          {tiles.map(t => (
            <Box key={`tile-${t.label}`} borderStyle="round" borderDimColor flexDirection="column" alignItems="center" width={tileW}>
              <Text bold color={t.color}>{String(t.n)}</Text>
              <Text dimColor>{t.label}</Text>
            </Box>
          ))}
        </Box>

        {waiting.length > 0 && (
          <Box flexDirection="column" borderStyle="double" borderColor="permission" paddingX={1}>
            <Text bold color="permission">
              {waiting.length === 1 ? '1 session is waiting for your OK' : `${waiting.length} sessions are waiting for your OK`}
            </Text>
            {waiting.map(p => (
              <Box key={`w-${p.surface}`} flexDirection="column" marginTop={1}>
                <Text>
                  <Text bold>{cut(sessionName(p), inner - 20)}</Text>
                  <Text dimColor> wants to</Text>
                </Text>
                <Box borderStyle="single" borderDimColor paddingX={1}>
                  <Text>{cut(p.what ?? '', inner - 6)}</Text>
                </Box>
                <Box flexDirection="row" gap={1}>
                  <Button key={`approve-${p.surface}`} variant="primary"
                    onPress={() => act($, ['approve', p.surface], `You allowed: ${cut(p.what ?? '', 50)} (${cut(sessionName(p), 24)})`)}>
                    Allow
                  </Button>
                  <Button key={`deny-${p.surface}`}
                    onPress={() => act($, ['deny', p.surface], `You said no to: ${cut(p.what ?? '', 50)} (${cut(sessionName(p), 24)})`)}>
                    Don't allow
                  </Button>
                  <Text dimColor>or tell Claude here what to do</Text>
                </Box>
              </Box>
            ))}
          </Box>
        )}

        <Box flexDirection="column">
          <Text bold>Sessions</Text>
          {cards.length === 0 && (
            <Text dimColor>{data ? 'No other sessions open in cmux yet.' : 'Looking…'}</Text>
          )}
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {cards.map(p => {
              const look = SESSION_LOOK[p.state]
              const name = sessionName(p)
              const proj = project(p)
              return (
                <Box key={`s-${p.surface}`} borderStyle="round" borderColor={p.state === 'prompt' ? 'permission' : undefined}
                  borderDimColor={p.state !== 'prompt'} flexDirection="column" paddingX={1} width={cardW}>
                  <Text color={look.color}>{look.dot} {look.label}</Text>
                  <Text bold>{cut(name, cardW - 4)}</Text>
                  <Text dimColor>{proj && proj !== name ? cut(proj, cardW - 4) : ' '}</Text>
                </Box>
              )
            })}
          </Box>
        </Box>

        <Box flexDirection="column">
          <Text bold>Pull requests your sessions opened</Text>
          <Box flexDirection="row" alignItems="center">
            {steps.map((step, i) => (
              <Box key={`flow-${step.st}`} flexDirection="row" alignItems="center">
                {stepBox(step)}
                {i < steps.length - 1 && <Text dimColor> ──▶ </Text>}
              </Box>
            ))}
            {count('stuck') > 0 && (
              <Box flexDirection="row" alignItems="center">
                <Text dimColor>   </Text>
                {stepBox({ st: 'stuck', label: 'Needs a fix' })}
              </Box>
            )}
          </Box>
          {prs.length === 0 && <Text dimColor>None yet. When a session opens a PR, it shows up here.</Text>}
          {shownPrs.map(pr => {
            const look = STAGE_LOOK[stageOf(pr)]
            const repo = pr.repo.split('/').pop() ?? pr.repo
            return (
              <Text key={`pr-${pr.repo}-${pr.number}`}>
                <Text color={look.color}>{look.glyph} {look.label.padEnd(15)}</Text>
                {cut(pr.title, Math.max(10, inner - 40))}
                <Text dimColor>  {repo} #{pr.number}</Text>
              </Text>
            )
          })}
          {prs.length > shownPrs.length && <Text dimColor>and {prs.length - shownPrs.length} more</Text>}
        </Box>

        <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
          <Text>
            <Text color={s.autoMerge ? 'success' : 'inactive'}>{s.autoMerge ? '● ' : '○ '}</Text>
            {s.autoMerge ? 'Merges PRs when checks pass' : "Doesn't merge PRs"}
          </Text>
          <Text>
            <Text color={s.autopilot ? 'success' : 'inactive'}>{s.autopilot ? '● ' : '○ '}</Text>
            {s.autopilot ? 'Allows safe prompts for you' : 'Asks you about every prompt'}
          </Text>
          <Text dimColor>change these: /{COMMAND} settings</Text>
        </Box>

        {items.length > 0 && (
          <Box flexDirection="column">
            <Text bold>Recently</Text>
            {items.slice(-4).map((it, i) => (
              <Text key={`f-${i}-${it.at}`}>
                <Text dimColor>{it.at}  </Text>
                <Text color={it.kind === 'needs-you' ? 'permission' : it.kind === 'merged' ? 'merged' : it.kind === 'error' || it.kind === 'merge-failed' ? 'error' : 'text'}>
                  {cut(it.text, inner - 8)}
                </Text>
              </Text>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
