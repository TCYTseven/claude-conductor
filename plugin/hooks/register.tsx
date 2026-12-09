import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { FeedItem, Filter, Pane, PullRequest, Prefs, Snapshot } from '../types'

// The dashboard is a view over the `conductor` CLI (github.com/TCYTseven/claude-conductor):
// every few seconds it runs `conductor tick`, which reads each session (through cmux, tmux, iTerm2 or Terminal.app), approves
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
  { autopilot: true, autoMerge: true, autoCommit: false, isRunning: false },
  { shape: 'settings-2' },
)
// The id of the dashboard block now in the conversation; older blocks fold to one line.
const row = atom({ plugin: 'conductor', key: 'row' } as const, null, { shape: 'row-1' })
// Which PR step the person clicked to narrow the list to; null shows them all.
const filter = atom({ plugin: 'conductor', key: 'filter' } as const, { prs: null }, { shape: 'filter-1' })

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
    if (s.autoCommit) argv.push('--commit')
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
      backend: data.backend,
      can_type: data.can_type,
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
    autoCommit: stored.autoCommit ?? s.autoCommit,
  }))
}

async function saveSettings($: EngineInterface, change: Partial<Prefs>) {
  await update($, settings, s => ({ ...s, ...change }))
  const s: Prefs = await read($, settings)
  await $.store.set('settings', { autopilot: s.autopilot, autoMerge: s.autoMerge, autoCommit: s.autoCommit })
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

function settingsLine(s: Prefs): string {
  return `Auto-merge ${s.autoMerge ? 'on' : 'off'}, auto-allow ${s.autopilot ? 'on' : 'off'}, auto-commit ${s.autoCommit ? 'on' : 'off'}`
}

// Told to the orchestrator itself, which commits its own work (conductor never types into this session).
const SELF_COMMIT =
  'Auto-commit is on: when you finish changes in a git repo, commit them to a new branch (not main), push, and open a PR with gh pr create without asking, unless the user told you not to commit. Conductor merges it once checks pass.'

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
  const commit = await $.ui.ask(
    'When a session finishes with uncommitted work, ask it to commit to a new branch and open a PR (unless you told it not to)?',
    { header: 'Auto-commit', options: [YES, NO] },
  )
  const autoMerge = merge === NO ? false : merge === YES ? true : s.autoMerge
  const autopilot = approve === NO ? false : approve === YES ? true : s.autopilot
  const autoCommit = commit === NO ? false : commit === YES ? true : s.autoCommit
  await saveSettings($, { autoMerge, autopilot, autoCommit })
  await log($, 'setting', settingsLine({ autoMerge, autopilot, autoCommit, isRunning: true }))
  return `Saved. Auto-merge PRs: ${autoMerge ? 'yes' : 'no'}. Allow safe prompts for you: ${autopilot ? 'yes' : 'no'}. Auto-commit: ${autoCommit ? 'yes' : 'no'}.`
}

// A Button only takes presses on its text, so pad each line to the box's width:
// then a click anywhere inside the box lands on it.
function block(lines: string[], width: number, center = false): string {
  return lines
    .map(l => {
      const t = cut(l, width)
      if (!center) return t.padEnd(width)
      const left = Math.floor((width - t.length) / 2)
      return (' '.repeat(Math.max(0, left)) + t).padEnd(width)
    })
    .join('\n')
}

async function openUrl($: EngineInterface, url: string | undefined) {
  if (!url) return
  const ran = await $.process.run(['open', url], { timeoutMs: 10000 }).catch(() => undefined)
  if (!ran || ran.exitCode !== 0) await $.process.run(['xdg-open', url], { timeoutMs: 10000 }).catch(() => undefined)
}

async function toggle($: EngineInterface, change: Partial<Prefs>) {
  await saveSettings($, change)
  const s: Prefs = await read($, settings)
  await log($, 'setting', change.autoMerge !== undefined
    ? (s.autoMerge ? 'Auto-merge is on' : 'Auto-merge is off: PRs wait for you')
    : change.autoCommit !== undefined
      ? (s.autoCommit ? 'Auto-commit is on: finished work gets committed to a branch and a PR' : 'Auto-commit is off: sessions commit only when asked')
      : (s.autopilot ? 'Auto-allow is on' : 'Auto-allow is off: every prompt waits for you'))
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
      description: 'Open the Conductor dashboard of all your sessions. Add "settings" to choose auto-merge, auto-allow and auto-commit.',
    })
    await $.tool.register({
      name: 'open_dashboard',
      description:
        'Open the Conductor dashboard in the conversation. It shows every running Claude Code session and what each is doing, approves permission prompts its safety policy calls safe, shows the ones that need the user, and merges the pull requests live sessions shipped once their checks pass. Call this when the user asks to open conductor, the dashboard, or to see/watch all their sessions.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'set_settings',
      description:
        'Change what Conductor (the orchestrator in this session) does on its own. auto_merge: merge the PRs the user\'s sessions open once every check passes. auto_allow: approve permission prompts its safety policy calls safe (risky ones always go to the user). auto_commit: when a session finishes with uncommitted work, ask it to commit to a new branch, push and open a PR, unless the user told it not to; while it is on, this session commits its own finished work the same way. Call this when the user says things like "stop merging PRs", "pause auto-merge", "don\'t approve anything", "ask me about every prompt", "turn auto-merge back on", "auto-commit my work" or "stop auto-committing". Leave out a field to keep it.',
      inputSchema: {
        type: 'object',
        properties: {
          auto_merge: { type: 'boolean', description: 'true to merge ready PRs automatically, false to leave them for the user' },
          auto_allow: { type: 'boolean', description: 'true to approve safe prompts automatically, false to send every prompt to the user' },
          auto_commit: { type: 'boolean', description: 'true to have sessions commit finished work to a new branch and open a PR, false to commit only when asked' },
        },
      },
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
    const s: Prefs = await read($, settings)
    return { text: `Conductor is on. Talk to me here to change what it does, like "stop merging PRs".${s.autoCommit ? ` ${SELF_COMMIT}` : ''}` }
  })

  on('tool.run', { tool: 'mcp__conductor__open_dashboard' }, async $ => {
    await openDashboard($)
    const s: Prefs = await read($, settings)
    return { result: `The Conductor dashboard is open in the conversation and refreshes every few seconds. ${settingsLine(s)}. The user can change these with /${COMMAND} settings.${s.autoCommit ? ` ${SELF_COMMIT}` : ''}` }
  })

  on('tool.run', { tool: 'mcp__conductor__set_settings' }, async ($, e) => {
    type Input = { auto_merge?: unknown; auto_allow?: unknown; auto_commit?: unknown }
    const args = e as unknown as Input & { input?: Input }
    const merge = args.auto_merge ?? args.input?.auto_merge
    const allow = args.auto_allow ?? args.input?.auto_allow
    const commit = args.auto_commit ?? args.input?.auto_commit
    const change: Partial<Prefs> = {}
    if (typeof merge === 'boolean') change.autoMerge = merge
    if (typeof allow === 'boolean') change.autopilot = allow
    if (typeof commit === 'boolean') change.autoCommit = commit
    if (Object.keys(change).length) await saveSettings($, change)
    const now: Prefs = await read($, settings)
    const text = settingsLine(now)
    await log($, 'setting', text)
    return { result: `${text}.${now.autoCommit ? ` ${SELF_COMMIT}` : ''}` }
  })

  // A slim bar above the prompt with the same controls. Blocks in the conversation
  // take clicks but never the keyboard; this bar does: ctrl+x tab focuses it, then
  // Tab / arrows walk its buttons and Enter presses one.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.plugin !== 'conductor' || e.props.hasSurvey) return next(e)
    const current: string | null = await read($, row)
    if (!current) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const data: Snapshot | null = await read($, snap)
    const s: Prefs = await read($, settings)
    const panes = (data?.panes ?? []).filter(p => p.state !== 'shell')
    const waiting = panes.filter(p => p.state === 'prompt' && p.decision !== 'approved')
    const first = waiting[0]
    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        <Text bold color="claude">Conductor</Text>
        <Button key="bar-merge" plain onPress={() => toggle($, { autoMerge: !s.autoMerge })}>
          <Text color={s.autoMerge ? 'success' : 'inactive'}>{s.autoMerge ? '●' : '○'}</Text> auto-merge
        </Button>
        <Button key="bar-allow" plain onPress={() => toggle($, { autopilot: !s.autopilot })}>
          <Text color={s.autopilot ? 'success' : 'inactive'}>{s.autopilot ? '●' : '○'}</Text> auto-allow
        </Button>
        <Button key="bar-commit" plain onPress={() => toggle($, { autoCommit: !s.autoCommit })}>
          <Text color={s.autoCommit ? 'success' : 'inactive'}>{s.autoCommit ? '●' : '○'}</Text> auto-commit
        </Button>
        {first && <Text color="permission">· {cut(sessionName(first), 18)}: {cut(first.what ?? '', 24)}</Text>}
        {first && (
          <Button key="bar-approve" variant="primary"
            onPress={() => act($, ['approve', first.surface], `You allowed: ${cut(first.what ?? '', 50)} (${cut(sessionName(first), 24)})`)}>
            Allow
          </Button>
        )}
        {first && (
          <Button key="bar-deny"
            onPress={() => act($, ['deny', first.surface], `You said no to: ${cut(first.what ?? '', 50)} (${cut(sessionName(first), 24)})`)}>
            Don't allow
          </Button>
        )}
        <Text dimColor>· go to</Text>
        {panes.slice(0, 6).map(p => (
          <Button key={`bar-go-${p.surface}`} plain dimColor
            onPress={() => act($, ['show', p.surface], `Opened ${cut(sessionName(p), 30)}`)}>
            {cut(sessionName(p), 16)}
          </Button>
        ))}
      </Box>
    )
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
    const f: Filter = await read($, filter)
    const W = Math.max(40, (e.viewport?.columns ?? 100) - 2)
    const inner = W - 4

    const panes = data?.panes ?? []
    const waiting = panes.filter(p => p.state === 'prompt' && p.decision !== 'approved')
    const working = panes.filter(p => p.state === 'busy')
    const prs: PullRequest[] = data?.prs ?? []
    const count = (st: Stage) => prs.filter(p => stageOf(p) === st).length

    // session cards, up to four across
    const perRow = Math.max(1, Math.min(4, Math.floor(inner / 30)))
    const cardW = Math.floor((inner - (perRow - 1)) / perRow)
    const cards = [...panes].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state])

    // PR flow: checking ──▶ ready ──▶ merged, each step a filter
    const steps: { st: Stage; label: string }[] = [
      { st: 'checking', label: 'Checking' },
      { st: 'ready', label: 'Ready' },
      { st: 'merged', label: 'Merged' },
    ]
    if (count('stuck') > 0) steps.push({ st: 'stuck', label: 'Needs a fix' })
    const stepW = Math.max(12, Math.min(20, Math.floor((inner - 20) / 4)))
    const listed = prs.filter(p => !f.prs || stageOf(p) === f.prs)
    const shownPrs = [...listed].sort((a, b) => STAGE_RANK[stageOf(a)] - STAGE_RANK[stageOf(b)]).slice(0, 6)

    // what the orchestrator is up to, in one line
    const summary = [
      `watching ${panes.filter(p => p.state !== 'shell').length} sessions`,
      working.length ? `${working.length} working` : '',
      waiting.length ? `${waiting.length} waiting for you` : '',
      count('merged') ? `${count('merged')} PRs merged` : '',
    ].filter(Boolean).join(' · ')

    return (
      <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1} width={W} gap={1}>
        {/* the orchestrator: this session, pinned on top */}
        <Box flexDirection="column" borderStyle="double" borderColor="claude" paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text>
              <Text bold color="claude">Orchestrator</Text>
              <Text dimColor>  pinned · this session</Text>
            </Text>
            <Text dimColor>{data ? `updated ${data.at}` : 'looking for sessions…'}</Text>
          </Box>
          <Text>{data ? cut(summary, inner - 4) : 'Starting up…'}</Text>
          <Box flexDirection="row" flexWrap="wrap" columnGap={1} marginTop={1}>
            <Button key="toggle-merge" onPress={() => toggle($, { autoMerge: !s.autoMerge })}>
              <Text color={s.autoMerge ? 'success' : 'inactive'}>{s.autoMerge ? '● ' : '○ '}</Text>
              {s.autoMerge ? 'Merging PRs when checks pass' : 'Not merging PRs'}
            </Button>
            <Button key="toggle-allow" onPress={() => toggle($, { autopilot: !s.autopilot })}>
              <Text color={s.autopilot ? 'success' : 'inactive'}>{s.autopilot ? '● ' : '○ '}</Text>
              {s.autopilot ? 'Allowing safe prompts' : 'Asking about every prompt'}
            </Button>
            <Button key="toggle-commit" onPress={() => toggle($, { autoCommit: !s.autoCommit })}>
              <Text color={s.autoCommit ? 'success' : 'inactive'}>{s.autoCommit ? '● ' : '○ '}</Text>
              {s.autoCommit ? 'Committing finished work to a PR' : 'Not auto-committing'}
            </Button>
            <Button key="refresh" dimColor onPress={() => tick($, true)}>Refresh</Button>
          </Box>
          <Text dimColor>Click a setting to flip it, or just tell me below: "stop merging PRs", "auto-commit my work".</Text>
        </Box>

        {data?.error && (
          <Box borderStyle="round" borderColor="error" paddingX={1}>
            <Text color="error">Couldn't read your sessions: {cut(data.error, inner - 30)}</Text>
          </Box>
        )}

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
                  <Button key={`goto-${p.surface}`} dimColor
                    onPress={() => act($, ['show', p.surface], `Opened ${cut(sessionName(p), 30)}`)}>
                    Go to session
                  </Button>
                </Box>
              </Box>
            ))}
          </Box>
        )}

        <Box flexDirection="column">
          <Text>
            <Text bold>Sessions</Text>
            <Text dimColor>  click one to jump to it</Text>
          </Text>
          {cards.length === 0 && (
            <Text dimColor>{data ? 'No other Claude Code sessions running yet.' : 'Looking…'}</Text>
          )}
          {data?.can_type === false && (
            <Text dimColor>Some sessions are watch-only. Run them in cmux, tmux, iTerm2 or Terminal.app to let Conductor answer their prompts and message them.</Text>
          )}
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {cards.map(p => {
              const look = SESSION_LOOK[p.state]
              const name = sessionName(p)
              const proj = project(p)
              const w = cardW - 4
              return (
                <Box key={`s-${p.surface}`} borderStyle="round" borderColor={p.state === 'prompt' ? 'permission' : undefined}
                  borderDimColor={p.state !== 'prompt'} paddingX={1} width={cardW}>
                  <Button key={`card-${p.surface}`} plain
                    onPress={() => act($, ['show', p.surface], `Opened ${cut(name, 30)}`)}>
                    <Text color={look.color}>{block([`${look.dot} ${look.label}`], w)}{'\n'}</Text>
                    <Text bold>{block([name], w)}{'\n'}</Text>
                    <Text dimColor>{block([proj && proj !== name ? proj : ''], w)}</Text>
                  </Button>
                </Box>
              )
            })}
          </Box>
        </Box>

        <Box flexDirection="column">
          <Text>
            <Text bold>Pull requests your sessions opened</Text>
            <Text dimColor>  click a step to filter, a PR to open it</Text>
          </Text>
          <Box flexDirection="row" alignItems="center">
            {steps.map((step, i) => {
              const look = STAGE_LOOK[step.st]
              const n = count(step.st)
              const isOn = f.prs === step.st
              const gap = step.st === 'stuck' ? '   ' : i > 0 ? ' ──▶ ' : ''
              return (
                <Box key={`flow-${step.st}`} flexDirection="row" alignItems="center">
                  {gap && <Text dimColor>{gap}</Text>}
                  <Box borderStyle={isOn ? 'double' : 'round'} borderColor={n || isOn ? look.color : undefined}
                    borderDimColor={!n && !isOn} width={stepW}>
                    <Button key={`step-${step.st}`} plain
                      onPress={() => update($, filter, old => ({ prs: old.prs === step.st ? null : step.st }))}>
                      <Text bold color={n ? look.color : 'inactive'}>{block([String(n)], stepW - 2, true)}{'\n'}</Text>
                      <Text dimColor={!n}>{block([step.label], stepW - 2, true)}</Text>
                    </Button>
                  </Box>
                </Box>
              )
            })}
          </Box>
          {f.prs && (
            <Box flexDirection="row" gap={1}>
              <Text dimColor>Showing only "{STAGE_LOOK[f.prs as Stage]?.label ?? f.prs}".</Text>
              <Button key="clear-filter" dimColor onPress={() => update($, filter, () => ({ prs: null }))}>Show all</Button>
            </Box>
          )}
          {prs.length === 0 && <Text dimColor>None yet. When a session opens a PR, it shows up here.</Text>}
          {shownPrs.map(pr => {
            const look = STAGE_LOOK[stageOf(pr)]
            const repo = pr.repo.split('/').pop() ?? pr.repo
            return (
              <Button key={`pr-${pr.repo}-${pr.number}`} plain onPress={() => openUrl($, pr.url ?? `https://github.com/${pr.repo}/pull/${pr.number}`)}>
                <Text color={look.color}>{look.glyph} {look.label.padEnd(15)}</Text>
                <Text>{cut(pr.title, Math.max(10, inner - 40))}</Text>
                <Text dimColor>{`  ${repo} #${pr.number}`.padEnd(Math.max(0, inner - 17 - Math.min(pr.title.length, Math.max(10, inner - 40))))}</Text>
              </Button>
            )
          })}
          {listed.length > shownPrs.length && <Text dimColor>and {listed.length - shownPrs.length} more</Text>}
        </Box>

        {items.length > 0 && (
          <Box flexDirection="column">
            <Text bold>Recently</Text>
            {items.slice(-4).map((it, i) => (
              <Text key={`f-${i}-${it.at}`}>
                <Text dimColor>{it.at}  </Text>
                <Text color={it.kind === 'needs-you' ? 'permission' : it.kind === 'merged' ? 'merged' : it.kind === 'commit' ? 'claude' : it.kind === 'error' || it.kind === 'merge-failed' ? 'error' : 'text'}>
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
