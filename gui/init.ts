import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type NamedValue = string | { name?: string | null }

interface Project {
  name?: string | null
  canonical?: string | null
  vcs?: string | null
  time?: {
    active?: number
  }
}

interface BoardItem {
  number: number
  title: string
  state: string
  url: string
  labels?: NamedValue[] | null
  body?: string | null
  author?: unknown
  updatedAt?: string
  issueType?: NamedValue | null
  headRefName?: string
  baseRefName?: string
  isDraft?: boolean
}

type Issue = BoardItem
type PullRequest = BoardItem
type ItemKind = "issue" | "pr"

interface BoardData {
  issues: Issue[]
  prs: PullRequest[]
}

const ISSUE_FIELDS = "number,title,state,url,labels,body,author,updatedAt,issueType"
const PR_FIELDS = "number,title,state,url,labels,body,author,updatedAt,headRefName,baseRefName,isDraft"
const BODY_LIMIT = 4000
const BOARD_WINDOW_ID = "board"
const BOARD_WINDOW_WIDTH = 1100
const BOARD_WINDOW_HEIGHT = 720
const BOARD_WINDOW_MIN_WIDTH = 480
const BOARD_WINDOW_MIN_HEIGHT = 360
const BOARD_STACK_WIDTH = 1100
// Total space reserved around the content for display edges and native chrome.
const BOARD_WINDOW_MARGIN = 80

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message
    if (typeof message === "string") return message
  }
  return "Unknown error"
}

function responseError(res: ServerResponse<unknown>, fallback: string): Error {
  const detail = (res.error || res.text || "").trim()
  return new Error(detail ? `${fallback}: ${detail}` : fallback)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function unwrapBoard(value: unknown): BoardData {
  const record = asRecord(value)
  if (!record) throw new Error("GitHub board returned an invalid response.")

  const output = asRecord(record.output) ?? record
  if (!Array.isArray(output.issues) || !Array.isArray(output.prs)) {
    throw new Error("GitHub board response did not contain issues and pull requests.")
  }

  return {
    issues: output.issues as Issue[],
    prs: output.prs as PullRequest[],
  }
}

function canonicalPath(project: Project): string {
  return project.canonical ?? ""
}

function activeTime(project: Project): number {
  return project.time?.active ?? 0
}

function normalizePath(path: string, windows: boolean): string {
  let normalized = path.trim().replace(/\\/g, "/")
  if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "")
  }
  return windows ? normalized.toLowerCase() : normalized
}

function normalizeProjects(input: Project[], windows: boolean): Project[] {
  const byPath = new Map<string, Project>()

  for (const project of input) {
    if ((project.vcs ?? "").trim().toLowerCase() !== "git") continue

    const key = normalizePath(canonicalPath(project), windows)
    if (!key) continue
    const existing = byPath.get(key)
    if (!existing || activeTime(project) > activeTime(existing)) {
      byPath.set(key, project)
    }
  }

  return Array.from(byPath.values()).sort((a, b) => activeTime(b) - activeTime(a))
}

function projectLabel(project: Project): string {
  const name = project.name?.trim()
  if (name) return name

  const canonical = canonicalPath(project)
  const normalized = canonical.replace(/\\/g, "/").replace(/\/+$/, "")
  const segments = normalized.split("/")
  return segments[segments.length - 1] || canonical || "Unknown project"
}

function nameOf(value: NamedValue | null | undefined): string {
  if (!value) return ""
  return (typeof value === "string" ? value : value.name ?? "").trim()
}

function labelNames(item: BoardItem): string[] {
  return (item.labels ?? []).map(nameOf).filter((name) => name.length > 0)
}

function statusColor(status: string): "status-success" | "status-warning" | "status-danger" | "text-weak" {
  if (status === "OPEN") return "status-success"
  if (status === "DRAFT") return "status-warning"
  if (status === "CLOSED") return "status-danger"
  return "text-weak"
}

function parseGhList(output: ProcessOutput, kind: string): unknown[] {
  if (!output.ok) {
    const detail = output.error || output.stderr.trim() || (output.timedOut ? "Timed out" : "")
    throw new Error(`gh ${kind} list failed${detail ? `: ${detail}` : ""}`)
  }

  try {
    const parsed: unknown = JSON.parse(output.stdout)
    if (!Array.isArray(parsed)) throw new Error("expected a JSON array")
    return parsed
  } catch (error) {
    throw new Error(`Could not parse gh ${kind} list output: ${errorMessage(error)}`)
  }
}

function buildPrompt(item: BoardItem, kind: ItemKind): string {
  const lines = [
    `Please help with this GitHub ${kind === "pr" ? "pull request" : "issue"}:`,
    "",
    `#${item.number} ${item.title}`,
    `URL: ${item.url}`,
    `State: ${(item.state || "open").toUpperCase()}`,
  ]

  if (kind === "issue") {
    const type = nameOf(item.issueType)
    const labels = labelNames(item)
    if (type) lines.push(`Type: ${type}`)
    if (labels.length > 0) lines.push(`Labels: ${labels.join(", ")}`)
  } else {
    if (item.headRefName && item.baseRefName) {
      lines.push(`Branch: ${item.headRefName} -> ${item.baseRefName}`)
    }
    if (item.isDraft) lines.push("Draft: yes")
  }

  const body = (item.body ?? "").trim()
  if (body) {
    lines.push("", "Body:", body.length > BODY_LIMIT ? `${body.slice(0, BODY_LIMIT)}\n\n[Body truncated]` : body)
  }

  return lines.join("\n")
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const System = ctx.GetService("System")
  const App = ctx.GetService("App")
  const Windows = ctx.GetService("Windows")

  let Process: ProcessService | null = null
  try {
    Process = ctx.GetService("Process")
  } catch {
    Process = null
  }

  const changed = ctx.CreateSignal()

  let isOpen = false
  let expectedCloseCount = 0
  let projects: Project[] = []
  let projectsLoading = false
  let projectsError: string | null = null
  let selectedDirectory = ""
  let currentServer: string | undefined
  let issues: Issue[] = []
  let prs: PullRequest[] = []
  let boardLoading = false
  let boardError: string | null = null
  let issueCreating = false
  let issueError: string | null = null
  let requestSeq = 0

  function boardClosed() {
    if (!isOpen) return
    isOpen = false
    requestSeq += 1
    projectsLoading = false
    boardLoading = false
    changed.Fire()
  }

  function closeBoard() {
    if (!isOpen) return
    expectedCloseCount += 1
    boardClosed()
    Windows.Close(BOARD_WINDOW_ID)
  }

  function windowClosed() {
    // A reopen can be queued before the previous window's onClose fires.
    // Only an unexpected OS close should tear down the current board state.
    if (expectedCloseCount > 0) {
      expectedCloseCount -= 1
      return
    }
    boardClosed()
  }

  function openBoardWindow() {
    const parent = Windows.ParentBounds()
    const displays = Windows.Displays()
    const primary = displays.find((candidate) => candidate.primary) ?? displays[0]
    const display = displays.find((candidate) => {
      if (!parent) return false
      const centerX = parent.x + parent.width / 2
      const centerY = parent.y + parent.height / 2
      return (
        centerX >= candidate.x &&
        centerX < candidate.x + candidate.width &&
        centerY >= candidate.y &&
        centerY < candidate.y + candidate.height
      )
    }) ?? primary

    // Display and parent bounds are physical pixels, but Open expects logical points.
    // Windows/X11 use the primary scale; macOS uses the target display's scale.
    const requestedScale = (App.Platform === "macos" ? display?.scale : primary?.scale) ?? parent?.scale ?? 1
    const scale = Number.isFinite(requestedScale) && requestedScale > 0 ? requestedScale : 1
    const bounds = display
      ? {
          x: display.workX / scale,
          y: display.workY / scale,
          width: display.workWidth / scale,
          height: display.workHeight / scale,
        }
      : parent
        ? { x: parent.x / scale, y: parent.y / scale, width: parent.width / scale, height: parent.height / scale }
        : null
    const width = bounds
      ? Math.max(BOARD_WINDOW_MIN_WIDTH, Math.min(BOARD_WINDOW_WIDTH, bounds.width - BOARD_WINDOW_MARGIN))
      : BOARD_WINDOW_WIDTH
    const height = bounds
      ? Math.max(BOARD_WINDOW_MIN_HEIGHT, Math.min(BOARD_WINDOW_HEIGHT, bounds.height - BOARD_WINDOW_MARGIN))
      : BOARD_WINDOW_HEIGHT

    Windows.Open(BOARD_WINDOW_ID, {
      width,
      height,
      x: bounds ? Math.round(bounds.x + (bounds.width - width) / 2) : undefined,
      y: bounds ? Math.round(bounds.y + (bounds.height - height) / 2) : undefined,
    })
  }

  async function loadBoardWithGh(directory: string, service: ProcessService): Promise<BoardData> {
    const [issueOutput, prOutput] = await Promise.all([
      service.RunAsync({
        program: "gh",
        args: ["issue", "list", "--state", "open", "--limit", "50", "--json", ISSUE_FIELDS],
        cwd: directory,
        timeout: 30,
      }),
      service.RunAsync({
        program: "gh",
        args: ["pr", "list", "--state", "open", "--limit", "50", "--json", PR_FIELDS],
        cwd: directory,
        timeout: 30,
      }),
    ])

    return {
      issues: parseGhList(issueOutput, "issue") as Issue[],
      prs: parseGhList(prOutput, "pr") as PullRequest[],
    }
  }

  async function loadBoard(directory: string, server: string | undefined): Promise<void> {
    if (!directory) return

    const seq = ++requestSeq
    projectsLoading = false
    boardLoading = true
    boardError = null
    changed.Fire()

    try {
      let board: BoardData
      try {
        const res = await Server.RpcAsync<unknown>(
          "github-board",
          "listBoard",
          { directory, state: "open", limit: 50 },
          { server, directory },
        )
        if (seq !== requestSeq) return
        if (!res.ok) throw responseError(res, "GitHub board RPC failed")
        board = unwrapBoard(res.json)
      } catch (rpcError) {
        if (seq !== requestSeq) return
        if (!Process) throw rpcError
        board = await loadBoardWithGh(directory, Process)
      }

      if (seq !== requestSeq) return
      issues = board.issues
      prs = board.prs
      boardLoading = false
      changed.Fire()
    } catch (error) {
      if (seq !== requestSeq) return
      issues = []
      prs = []
      boardLoading = false
      boardError = errorMessage(error)
      changed.Fire()
    }
  }

  async function loadProjects(requestedDirectory: string, server: string | undefined): Promise<void> {
    const seq = ++requestSeq
    projects = []
    projectsLoading = true
    projectsError = null
    issueError = null
    selectedDirectory = requestedDirectory
    issues = []
    prs = []
    boardLoading = false
    boardError = null
    changed.Fire()

    let directoryToLoad = ""
    try {
      const res = await Server.RequestAsync<Project[]>(
        "GET",
        "/api/project?archived=false",
        undefined,
        { server, directory: requestedDirectory || undefined },
      )
      if (seq !== requestSeq) return
      if (!res.ok) throw responseError(res, "Could not load projects")
      if (!Array.isArray(res.json)) throw new Error("Project response was not an array.")

      projects = normalizeProjects(res.json, App.Platform === "windows")
      projectsLoading = false

      const requestedKey = normalizePath(requestedDirectory, App.Platform === "windows")
      const match = requestedKey
        ? projects.find((project) => normalizePath(canonicalPath(project), App.Platform === "windows") === requestedKey)
        : undefined
      const recentGit = projects.find((project) => (project.vcs ?? "").toLowerCase() === "git")
      const selected = match ?? recentGit ?? projects[0]
      selectedDirectory = selected ? canonicalPath(selected) : ""
      directoryToLoad = selectedDirectory
      changed.Fire()
    } catch (error) {
      if (seq !== requestSeq) return
      projectsLoading = false
      projectsError = errorMessage(error)
      issues = []
      prs = []
      changed.Fire()
      return
    }

    if (directoryToLoad) await loadBoard(directoryToLoad, server)
  }

  async function toggleBoard(props: SidebarSlotProps): Promise<void> {
    if (isOpen) {
      closeBoard()
      return
    }

    const route = App.Route()
    currentServer = props.server ?? route.server
    isOpen = true
    changed.Fire()
    openBoardWindow()
    await loadProjects(props.directory ?? route.directory ?? "", currentServer)
  }

  async function retry(): Promise<void> {
    if (projectsError) {
      await loadProjects(selectedDirectory, currentServer)
      return
    }
    if (selectedDirectory) await loadBoard(selectedDirectory, currentServer)
  }

  async function refresh(): Promise<void> {
    if (projectsLoading || boardLoading) return
    if (projectsError) {
      await retry()
      return
    }
    if (selectedDirectory) await loadBoard(selectedDirectory, currentServer)
  }

  async function createIssue(): Promise<void> {
    const directory = selectedDirectory
    if (!directory || issueCreating) return

    issueCreating = true
    issueError = null
    changed.Fire()

    try {
      const response = await Server.RpcAsync<unknown>(
        "github-board",
        "getRepositoryUrl",
        { directory },
        { server: currentServer, directory },
      )
      if (!response.ok) throw responseError(response, "GitHub repository lookup failed")

      const responseRecord = asRecord(response.json)
      const outputRecord = asRecord(responseRecord?.output) ?? responseRecord
      const url = outputRecord?.url
      if (typeof url !== "string") throw new Error("GitHub CLI returned an invalid repository URL.")

      const repoUrl = /^(https?):\/\/((?:[A-Z\d.-]+|\[[\da-f:]+\])(?::\d+)?)(\/[A-Z\d._~!$&'()*+,;=:@%/-]*)?\/?$/i.exec(
        url.trim(),
      )
      if (!repoUrl) {
        throw new Error("GitHub CLI returned an invalid repository URL.")
      }
      if (selectedDirectory !== directory) return
      const path = (repoUrl[3] ?? "").replace(/\/+$/, "")
      System.OpenExternal(`${repoUrl[1]}://${repoUrl[2]}${path}/issues/new`)
    } catch (error) {
      if (selectedDirectory === directory) issueError = errorMessage(error)
    } finally {
      issueCreating = false
      changed.Fire()
    }
  }

  function startItem(item: BoardItem, kind: ItemKind) {
    if (!selectedDirectory) return

    const prompt = buildPrompt(item, kind)
    const directory = selectedDirectory
    const server = currentServer
    closeBoard()

    if (server) {
      Layout.OpenDraft({ serverKey: server, directory, prompt })
    } else {
      Layout.NewDraft(directory, prompt)
    }
  }

  function renderCard(view: View, item: BoardItem, kind: ItemKind): UiNode {
    const state = (item.state || "open").toUpperCase()
    const status = state === "CLOSED" ? "CLOSED" : kind === "pr" && item.isDraft ? "DRAFT" : state
    const type = kind === "issue" ? nameOf(item.issueType) || labelNames(item)[0] || "" : ""
    const metadata: UiNode[] = [
      ui.text("STATUS:", { size: 12, mono: true, color: "text-weak" }),
      ui.text(status, { size: 12, mono: true, weight: "semibold", color: statusColor(status) }),
    ]

    if (type) {
      metadata.push(
        ui.text("TYPE:", { size: 12, mono: true, color: "text-weak" }),
        ui.text(type.toUpperCase(), { size: 12, mono: true, weight: "semibold", color: "status-warning" }),
      )
    }

    return ui.frame(
      {
        key: `${kind}-${item.number}`,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
        radius: 16,
        pad: 20,
        gap: 14,
        w: "full",
      },
      [
        ui.text(`${item.title} #${item.number}`, {
          size: 16,
          weight: "medium",
          color: "text-strong",
          wrap: true,
          textAlign: "center",
          w: "full",
        }),
        kind === "pr" && item.headRefName && item.baseRefName
          ? ui.text(`${item.headRefName} -> ${item.baseRefName}`, {
              size: 12,
              mono: true,
              color: "text-weak",
              textAlign: "center",
              truncate: true,
              w: "full",
            })
          : null,
        ui.row({ justify: "center", align: "center", gap: 20, wrap: true, w: "full" }, metadata),
        ui.row({ justify: "center", align: "center", gap: 14, mt: 4, wrap: true, w: "full" }, [
          ui.button({
            text: "Open in Github",
            icon: "github",
            variant: "contrast",
            size: "normal",
            onPress: view.Handler(() => System.OpenExternal(item.url)),
          }),
          ui.button({
            text: "Start",
            variant: "primary",
            size: "normal",
            onPress: view.Handler(() => startItem(item, kind)),
          }),
        ]),
      ],
    )
  }

  function renderColumn(view: View, kind: ItemKind, items: BoardItem[], fillHeight = true): UiNode {
    const title = kind === "issue" ? "Issues" : "PRs"
    const empty = kind === "issue" ? "No open issues found." : "No open pull requests found."
    const loading = boardLoading || projectsLoading
    const content: UiNode[] = []

    if (loading) {
      content.push(
        ui.col({ grow: fillHeight ? 1 : undefined, center: true, gap: 12, pad: 20 }, [
          ui.loader({ size: 24 }),
          ui.text(kind === "issue" ? "Loading issues..." : "Loading pull requests...", {
            size: 13,
            color: "text-weak",
          }),
        ]),
      )
    } else if (items.length === 0) {
      content.push(
        ui.col({ grow: fillHeight ? 1 : undefined, center: true, pad: 20 }, [
          ui.text(empty, { size: 14, color: "text-weak", textAlign: "center", wrap: true }),
        ]),
      )
    } else {
      for (const item of items) content.push(renderCard(view, item, kind))
    }

    return ui.col({ grow: fillHeight ? 1 : undefined, h: fillHeight ? "full" : undefined, gap: 16, shrink: true, w: "full" }, [
      ui.row({ justify: "center", align: "center", gap: 8, w: "full" }, [
        ui.text(title, { size: 20, weight: "semibold", color: "text-strong" }),
        ui.text(String(items.length), { size: 12, mono: true, color: "text-weak" }),
      ]),
      ui.col({ scrollY: fillHeight, grow: fillHeight ? 1 : undefined, gap: 16, pr: 8, w: "full" }, content),
    ])
  }

  function renderError(view: View, message: string): UiNode {
    return ui.col({ grow: 1, center: true, px: 40, py: 24 }, [
      ui.frame(
        {
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
          radius: 16,
          pad: 24,
          gap: 16,
          align: "center",
          w: "full",
          maxW: 560,
        },
        [
          ui.icon("warning", { size: 28, color: "status-warning" }),
          ui.text("Unable to load GitHub board", {
            size: 18,
            weight: "semibold",
            color: "text-strong",
            textAlign: "center",
            wrap: true,
            w: "full",
          }),
          ui.text(message, {
            size: 13,
            color: "text-weak",
            textAlign: "center",
            wrap: true,
            w: "full",
          }),
          ui.button({
            text: "Retry",
            icon: "refresh",
            variant: "primary",
            size: "normal",
            onPress: view.Handler(async () => retry()),
          }),
        ],
      ),
    ])
  }

  ctx.AddSlot({
    id: "github-board-nav",
    at: "sidebar.footer",
    order: Number.MAX_SAFE_INTEGER,
    render: (view, props) => {
      const version = `${changed.Version()}:${props.server ?? ""}:${props.directory ?? ""}`
      return view.Memo("github-board-nav", version, () =>
        ui.row(
          {
            key: "github-board-nav-button",
            w: "full",
            gap: 10,
            px: 12,
            py: 8,
            radius: 8,
            align: "center",
            selected: isOpen,
            hover: "surface-hover",
            press: "surface-press",
            cursor: "pointer",
            role: "button",
            focusable: true,
            label: "Github board",
            onPress: view.Handler(async () => toggleBoard(props)),
          },
          [
            ui.icon("github", { size: 16, color: isOpen ? "text-strong" : "icon-base" }),
            ui.text("Github board", {
              size: 13,
              weight: isOpen ? "semibold" : "regular",
              color: isOpen ? "text-strong" : "text-base",
              grow: 1,
            }),
          ],
        ),
      )
    },
  })

  ctx.AddWindow({
    id: BOARD_WINDOW_ID,
    title: "GitHub Board",
    width: BOARD_WINDOW_WIDTH,
    height: BOARD_WINDOW_HEIGHT,
    minWidth: BOARD_WINDOW_MIN_WIDTH,
    minHeight: BOARD_WINDOW_MIN_HEIGHT,
    render: (view, props) => {
      const stacked = props.width < BOARD_STACK_WIDTH
      const version = `${changed.Version()}:${props.width}:${props.height}`
      return view.Memo("github-board-window", version, () => {
        if (!isOpen) return null

        const error = projectsError || boardError
        const options = projects
          .filter((project) => canonicalPath(project).length > 0)
          .map((project) => ({ value: canonicalPath(project), label: projectLabel(project) }))

        // Keep the actions on their own row so they remain usable at narrow widths.
        const header = ui.frame(
          {
            direction: "col",
            gap: 8,
            px: 32,
            py: 16,
            w: "full",
            border: "border-weak",
            borderSides: [0, 0, 1, 0],
          },
          [
            ui.row({ align: "center", gap: 20, shrink: true, wrap: true, w: "full" }, [
              ui.text("GITHUB BOARD", {
                size: 24,
                weight: "bold",
                mono: true,
                color: "text-strong",
                tracking: 1,
                noWrap: true,
              }),
              ui.text("PROJECT:", { size: 13, mono: true, color: "text-weak", noWrap: true }),
              ui.select({
                key: "github-board-project",
                value: selectedDirectory,
                placeholder: "Select project...",
                options,
                w: 280,
                shrink: true,
                minW: 160,
                disabled: projectsLoading,
                onChange: view.Handler(async (event) => {
                  const directory = event.value
                  if (!directory || directory === selectedDirectory) return
                  selectedDirectory = directory
                  issueError = null
                  issues = []
                  prs = []
                  boardError = null
                  changed.Fire()
                  await loadBoard(directory, currentServer)
                }),
              }),
            ]),
            ui.row({ align: "center", justify: "end", gap: 8, wrap: true, w: "full" }, [
              ui.button({
                key: "github-board-new-issue",
                text: "New issue",
                variant: "primary",
                size: "normal",
                loading: issueCreating,
                disabled: !selectedDirectory || issueCreating,
                onPress: view.Handler(async () => createIssue()),
              }),
              ui.button({
                key: "github-board-refresh",
                icon: "refresh",
                text: "Refresh",
                variant: "ghost",
                size: "normal",
                loading: boardLoading || projectsLoading,
                disabled: !selectedDirectory || boardLoading || projectsLoading,
                onPress: view.Handler(async () => refresh()),
              }),
              ui.button({
                key: "github-board-close",
                icon: "close",
                label: "Close GitHub board",
                variant: "ghost",
                size: "normal",
                onPress: view.Handler(() => closeBoard()),
              }),
            ]),
            issueError
              ? ui.text(issueError, { size: 12, color: "status-danger", wrap: true, w: "full" })
              : null,
          ],
        )

        const content = error
          ? renderError(view, error)
          : stacked
            ? ui.col({ scrollY: true, grow: 1, gap: 16, px: 24, py: 24, w: "full", shrink: true, minH: 0 }, [
                renderColumn(view, "issue", issues, false),
                renderColumn(view, "pr", prs, false),
              ])
            : ui.row({ grow: 1, gap: 32, px: 40, py: 24, w: "full", shrink: true, minH: 0 }, [
                renderColumn(view, "issue", issues),
                renderColumn(view, "pr", prs),
              ])

        return ui.frame(
          {
            key: "github-board-root",
            direction: "col",
            w: "full",
            h: "full",
            fill: "bg-base",
            keys: ["Escape"],
            focusable: true,
            role: "region",
            label: "GitHub Board",
            onKey: view.Handler((event) => {
              if (event.keyName === "Escape") closeBoard()
            }),
          },
          [header, content],
        )
      })
    },
    onClose: windowClosed,
  })
})
