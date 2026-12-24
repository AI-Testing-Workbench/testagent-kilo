import { describe, it, expect } from "bun:test"

// vscode mock is provided by the shared preload (tests/setup/vscode-mock.ts)
const vscode = await import("vscode")
const { KiloProvider } = await import("../../src/KiloProvider")

type State = "connecting" | "connected" | "disconnected" | "error"

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mkMessage(id: string, role: "user" | "assistant", time = 0) {
  return {
    info: {
      id,
      sessionID: "s1",
      role,
      time: { created: time },
    },
    parts: [],
  }
}

function mkResult(items: unknown[]) {
  return { data: items, response: { headers: new Headers() } }
}

function createClient(options?: {
  messagesDeferred?: Deferred<{ data: unknown[]; response: { headers: Headers } }>
  messagesData?: unknown[]
  deleteDeferred?: Deferred<unknown>
  sessionData?: unknown
}) {
  const calls: { before?: string; directory?: string; limit?: number }[] = []
  const gets: { directory?: string }[] = []
  return {
    calls,
    gets,
    session: {
      list: async () => ({ data: [] }),
      get: async (params: { directory?: string } = {}) => {
        gets.push({ directory: params.directory })
        return { data: options?.sessionData ?? null }
      },
      status: async () => ({ data: {} }),
      messages: async (params: { before?: string; directory?: string; limit?: number }) => {
        calls.push({ before: params.before, directory: params.directory, limit: params.limit })
        if (options?.messagesDeferred) return options.messagesDeferred.promise
        return mkResult(options?.messagesData ?? [])
      },
      delete: async () => {
        if (options?.deleteDeferred) return options.deleteDeferred.promise
        return { data: {} }
      },
    },
    provider: { list: async () => ({ data: { all: [], connected: {}, default: {} } }) },
    app: { agents: async () => ({ data: [] }) },
    config: { get: async () => ({ data: {} }) },
    kilo: {
      notifications: async () => ({ data: [] }),
      profile: async () => ({ data: {} }),
    },
    command: { list: async () => ({ data: [] }) },
  }
}

function createConnection(client: ReturnType<typeof createClient>) {
  return {
    connect: async () => {},
    getClient: () => client,
    onEventFiltered: () => () => undefined,
    onStateChange: (_l: (s: State) => void) => () => undefined,
    onNotificationDismissed: () => () => undefined,
    onLanguageChanged: () => () => undefined,
    onProfileChanged: () => () => undefined,
    onMigrationComplete: () => () => undefined,
    onFavoritesChanged: () => () => undefined,
    onClearPendingPrompts: () => () => undefined,
    registerDirectoryProvider: () => () => undefined,
    getServerInfo: () => ({ port: 12345 }),
    getConnectionState: () => "connected" as const,
    resolveEventSessionId: () => undefined,
    recordMessageSessionId: () => undefined,
    notifyNotificationDismissed: () => undefined,
    pruneSession: () => undefined,
    registerFocused: () => undefined,
    unregisterFocused: () => undefined,
  }
}

type ProviderInternals = {
  connectionState: State
  webview: { postMessage: (message: unknown) => Promise<unknown> } | null
  trackedSessionIds: Set<string>
  handleLoadMessages: (
    sid: string,
    opts?: { mode?: string; before?: string; limit?: number; firstLoad?: boolean },
  ) => Promise<void>
  handleDeleteSession: (sid: string) => Promise<void>
  syncChildSession: (sid: string) => Promise<void>
  contextSessionID?: string
  setupWebviewMessageHandler: (webview: {
    onDidReceiveMessage: (cb: (message: unknown) => Promise<void>) => { dispose: () => void }
  }) => void
}

function makeProvider(client: ReturnType<typeof createClient>) {
  const connection = createConnection(client)
  const provider = new KiloProvider({} as never, connection as never)
  const internal = provider as unknown as ProviderInternals
  internal.connectionState = "connected"
  const sent: unknown[] = []
  internal.webview = {
    postMessage: async (message: unknown) => {
      sent.push(message)
    },
  }
  return { provider, internal, sent }
}

describe("KiloProvider.handleLoadMessages / focus mode freshness", () => {
  it("refetches the tail page on focus-mode reselection and posts a reconcile snapshot", async () => {
    // Regression: switching to an already-loaded session sent mode: "focus"
    // which only refreshed session metadata and status — not messages. If
    // SSE dropped events during the gap (reconnect, missed child-task
    // messages, backend crash-restart) the webview showed stale content with
    // no way to recover short of reloading the extension. Focus mode must
    // still reconcile the tail against the server snapshot so silent drift
    // self-heals on the next session switch.
    const messages = [
      mkMessage("m1", "user", 1),
      mkMessage("m2", "assistant", 2),
      mkMessage("m3", "user", 3), // delivered after SSE reconnect, missed by webview
    ]
    const client = createClient({ messagesData: messages })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    await internal.handleLoadMessages("s1", { mode: "focus" })

    // Server must be hit to reconcile the current state.
    expect(client.calls.length).toBeGreaterThanOrEqual(1)

    // Must post a messagesLoaded snapshot tagged reconcile — not replace —
    // so the webview merges without tearing down existing reactive proxies.
    const loaded = sent.find(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    ) as { mode?: string; messages: { id: string }[] } | undefined
    expect(loaded).toBeDefined()
    expect(loaded!.mode).toBe("reconcile")
    expect(loaded!.messages.map((m) => m.id)).toContain("m3")
  })

  it("throttles repeat focus-mode reconciles within 1s", async () => {
    // Regression: rapid session tab switching (A→B→A) used to stack up one
    // reconcile fetch per click, each doing a full-page fetch + 80-message
    // reactive-store reconcile. A 1s throttle kills the redundant work while
    // still catching SSE drops on normal use patterns.
    const client = createClient({ messagesData: [mkMessage("m1", "user", 1)] })
    const { internal } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    await internal.handleLoadMessages("s1", { mode: "focus" })
    const callsAfterFirst = client.calls.length

    // Second focus within the throttle window — no fetch should happen.
    await internal.handleLoadMessages("s1", { mode: "focus" })
    expect(client.calls.length).toBe(callsAfterFirst)
  })

  it("does not throttle a first load (focus + firstLoad) inside the 1s window", async () => {
    // Regression (SDT first-load stuck spinner): selectSession sends focus
    // with firstLoad: true for locally-created sessions while the webview
    // shows its spinner. If a reconcile completed <1s earlier (e.g. the
    // session was dropped from the loaded set by an archive-restore), the
    // throttle used to silently drop the request — no messagesLoaded ever
    // arrived, and no SSE event clears the webview loading flag, so the chat
    // showed "加载中" forever while the agent kept working. First loads must
    // always get a response.
    const client = createClient({ messagesData: [mkMessage("m1", "user", 1)] })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    // Seed the throttle window with a completed focus→reconcile.
    await internal.handleLoadMessages("s1", { mode: "focus" })
    const callsAfterFirst = client.calls.length
    const loadedAfterFirst = sent.filter(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    ).length

    // First load inside the window — must fetch AND post messagesLoaded.
    await internal.handleLoadMessages("s1", { mode: "focus", firstLoad: true })
    expect(client.calls.length).toBe(callsAfterFirst + 1)
    const loadedAfterSecond = sent.filter(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    ).length
    expect(loadedAfterSecond).toBe(loadedAfterFirst + 1)
  })

  it("does not post messagesLoaded on focus when the session is no longer tracked", async () => {
    // Defensive: if the user deletes the session while the background focus
    // refetch is in flight, drop the response (same invariant as prepend).
    const messages = defer<{ data: unknown[]; response: { headers: Headers } }>()
    const client = createClient({ messagesDeferred: messages })
    const { internal, sent } = makeProvider(client)
    internal.trackedSessionIds.add("s1")

    const load = internal.handleLoadMessages("s1", { mode: "focus" })
    await internal.handleDeleteSession("s1")
    messages.resolve(mkResult([mkMessage("m1", "user", 10)]))
    await load

    const loaded = sent.filter(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    )
    expect(loaded).toEqual([])
  })
})

describe("KiloProvider.loadMessages / sub-agent viewer full history", () => {
  it("loads all messages without the MESSAGE_PAGE_LIMIT cap (sub-agent viewer needs full turn history)", async () => {
    // Regression: SubAgentViewerProvider used to call client.session.messages
    // with no limit, loading every turn. After switching to provider.loadMessages
    // it inherited the 80-message page cap and sub-agents with more than 80
    // turns would open truncated with no visible indicator. loadMessages() is
    // the sub-agent viewer's single entry point — it must request the full
    // transcript.
    const big = Array.from({ length: 200 }, (_, i) => mkMessage(`m${i}`, i % 2 === 0 ? "user" : "assistant", i))
    const client = createClient({ messagesData: big })
    const { provider, sent } = makeProvider(client)

    await provider.loadMessages("s1")

    const loaded = sent.find(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    ) as { messages: unknown[] } | undefined
    expect(loaded).toBeDefined()
    expect(loaded!.messages).toHaveLength(200)

    // Server contract: limit: 0 (or undefined) returns everything.
    expect(client.calls).toHaveLength(1)
    const limit = client.calls[0]?.limit
    expect(limit === undefined || limit === 0).toBe(true)
  })

  it("passes the child session directory when opening a sub-agent viewer", async () => {
    const client = createClient()
    const { provider, internal } = makeProvider(client)
    const calls: unknown[][] = []
    const exec = vscode.commands.executeCommand
    ;(vscode.commands as { executeCommand: (...args: unknown[]) => Promise<unknown> }).executeCommand = async (
      ...args
    ) => {
      calls.push(args)
      return undefined
    }

    const box: { handler?: (message: unknown) => Promise<void> } = {}
    internal.setupWebviewMessageHandler({
      onDidReceiveMessage: (cb) => {
        box.handler = cb
        return { dispose: () => {} }
      },
    })
    provider.setSessionDirectory("s1", "/worktree")

    try {
      await box.handler?.({ type: "openSubAgentViewer", sessionID: "s1", title: "child task" })
    } finally {
      ;(vscode.commands as { executeCommand: (...args: unknown[]) => Promise<unknown> }).executeCommand = exec
    }

    expect(calls).toEqual([["testagent.new.openSubAgentViewer", "s1", "child task", "/worktree"]])
  })

  it("syncs child sessions using the current context directory", async () => {
    const client = createClient({
      sessionData: {
        id: "child",
        title: "child task",
        parentID: "parent",
        directory: "/worktree",
      },
    })
    const { provider, internal } = makeProvider(client)
    provider.setSessionDirectory("parent", "/worktree")
    internal.contextSessionID = "parent"

    await internal.syncChildSession("child")

    expect(client.gets[0]).toEqual({ directory: "/worktree" })
    expect(client.calls[0]).toEqual({ before: undefined, directory: "/worktree", limit: 0 })
  })
})

describe("KiloProvider.handleLoadMessages / prepend into deleted session", () => {
  it("does not post messagesLoaded for a session deleted mid-prepend", async () => {
    // Regression: handleLoadMessages fires fire-and-forget from the webview
    // message dispatcher. If the user deletes the session while a prepend
    // fetch is in flight, the response still arrives and posts messagesLoaded
    // for a now-dead session ID, resurrecting a ghost entry in the webview
    // store until something else clears it.
    const messages = defer<{ data: unknown[]; response: { headers: Headers } }>()
    const client = createClient({ messagesDeferred: messages })
    const { internal, sent } = makeProvider(client)

    // Simulate the session being tracked (as it would after the initial load).
    internal.trackedSessionIds.add("s1")

    const load = internal.handleLoadMessages("s1", { mode: "prepend", before: "cursor-1", limit: 80 })

    // User deletes the session while the fetch is still pending.
    await internal.handleDeleteSession("s1")

    // Fetch finally resolves after deletion.
    messages.resolve(mkResult([mkMessage("m1", "user", 10)]))
    await load

    const loaded = sent.filter(
      (msg) => typeof msg === "object" && msg && (msg as { type?: unknown }).type === "messagesLoaded",
    )
    expect(loaded).toEqual([])
  })
})
