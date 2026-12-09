export type Pane = {
  n: number
  surface: string
  title: string
  session_id: string | null
  cwd: string | null
  state: 'prompt' | 'busy' | 'idle' | 'shell' | 'unknown'
  kind?: string | null
  what?: string
  decision?: 'safe' | 'ask' | 'approved'
  reason?: string
}

export type PullRequest = {
  repo: string
  number: number
  title: string
  url?: string
  action: string
  reason: string
  session?: string | null
}

export type Snapshot = {
  at: string
  panes: Pane[]
  prs: PullRequest[]
  pr_scan_at: string | null
  // How conductor reaches the sessions, e.g. "tmux,terminal", or "none"
  backend?: string
  // false when some session runs in a terminal conductor can only watch
  can_type?: boolean
  error?: string
}

export type FeedItem = { at: string; kind: string; text: string }

export type Filter = { prs: string | null }

export type Prefs = { autopilot: boolean; autoMerge: boolean; autoCommit: boolean; isRunning: boolean }

declare module 'claude-code' {
  interface PluginState {
    conductor: {
      snap: Shaped<Snapshot | null>
      feed: Shaped<FeedItem[]>
      prefs: Shaped<Prefs>
      row: Shaped<string | null>
      filter: Shaped<Filter>
    }
  }
}
