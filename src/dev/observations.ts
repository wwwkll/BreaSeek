/**
 * Tool-evidence observation collector for coding mode V1 (G2).
 *
 * Pure function: it reads only the supplied public messages / session events
 * and never touches the filesystem, the network, DSH, a profile, or a real
 * session log. `collectToolEvidence(messages, options)` pairs tool calls with
 * their results, reduces compression duplicates, maps tool names to evidence
 * kinds, and binds workspace paths. It never decides acceptance: a successful
 * test command only yields `kind:'test'`, `outcome:'ok'` with
 * `acceptance:'not_assessed'`.
 *
 * Supported input shapes (mixed freely in one array, in conversation order):
 *
 * 1. DSH session-log events
 *    - `{ type:'tool/call', seq?, data:{ callId, name, arguments, turn?, step? } }`
 *    - `{ type:'tool/result', seq?, data:{ message:{ toolCallId, source:{kind:'tool',callId},
 *      content, isError }, error?, meta?, sourceEventSeqs?, turn?, step? } }`
 *    - `{ type:'assistant/message', data:{ message } }` and similar envelopes
 *      whose `data.message` carries tool-call blocks.
 * 2. Plain conversation messages
 *    - assistant message with `content:[{type:'tool-call', id, name, arguments}]`
 *      or OpenAI-style `tool_calls` / `toolCalls`.
 *    - tool-result message with `toolCallId` / `source:{kind:'tool',callId}` /
 *      `role:'tool'` (detection is shape-based, not `role`-based; DSH uses
 *      `role:'tool'`, but older or compacted shapes may not).
 *    - a user-role message carrying `{type:'tool-result', toolCallId, content}`
 *      content blocks.
 *
 * Pairing and de-duplication:
 *    - `tool/call.data.callId` (or the call block id) is paired with the first
 *      result for that call id (`message.toolCallId` or `message.source.callId`).
 *    - The first call source for a call id wins; later duplicates only fill in
 *      missing metadata. A call event whose sequence number was already used by
 *      another call is treated as a compression duplicate.
 *    - The first result for a call id wins; later results are ignored, even
 *      when their `isError` differs. Duplicate result event sequences and
 *      duplicate `sourceEventSeqs` are ignored as compression copies.
 *    - A result with conflicting call ids is rejected as malformed rather than
 *      guessed. A call without a result becomes `outcome:'unknown'`; a result
 *      without a call is ignored and counted in `stats.unmatchedResults`.
 *
 * Outcomes:
 *    - `'ok'`       tool result succeeded and (for file/search/command tools)
 *                   the target is bound to the current workspace.
 *    - `'failed'`   result reported `isError`, an `error`, a denial, a non-zero
 *                   command exit, a signal/timeout/stop, or a sandbox denial.
 *    - `'skipped'`  result succeeded but every explicit target was outside the
 *                   workspace / allowed roots (or was the workspace root dir or
 *                   an external URL), so it is not workspace evidence.
 *    - `'unknown'`  no matching result, or a command that did not complete
 *                   (background / promoted), or an explicit null exit status.
 *
 * `confirmed` means only "the tool call completed successfully" (`outcome:'ok'`).
 * `workspaceEvidence` is the flag callers must use to bind evidence to the
 * workspace: `confirmed && workspaceBound`. Neither flag nor `outcome:'ok'`
 * on a test event means acceptance passed; `acceptance` is always
 * `'not_assessed'`.
 *
 * File versions (digest):
 *    This collector performs no IO, so it cannot observe a file version. It
 *    never computes or guesses a digest. A caller may pass trusted digests via
 *    `options.digests` keyed by workspace-relative (or absolute) path; only
 *    those exact, non-empty strings are attached. Otherwise `digest` is left
 *    absent ("留空"). Files with conflicting supplied digests are left without
 *    a digest and a note is emitted.
 *
 * Known limits (not verified against real host sessions here; tests use
 * synthetic messages):
 *    - Path binding is lexical. Symlinks, Windows 8.3 names, case-only path
 *      differences, and files that changed between the call and the result are
 *      not resolved. Relative paths are resolved against `workspaceRoot`.
 *    - `grep` / `glob` are mapped to `kind:'read'`. Their `path` argument is a
 *      search scope (file or directory), so it is checked for workspace
 *      containment but is not bound as a file; only explicit file fields
 *      (`file`, `file_path`, `files`, ...) are bound. Matched paths are not
 *      parsed out of result text. A workspace-bound search with no file
 *      binding still records `workspaceEvidence:true` with `files:[]`.
 *    - Command test detection is a conservative command-line heuristic over
 *      known test invocations; a command wrapped in an unusual shell/string
 *      may be classified as `other`. A non-error command result with no exit
 *      marker is treated as exit 0 (matching DSH pwsh's documented rendering)
 *      and flagged `exitCodeInferred:true`.
 *    - `apply_patch` / `patch` targets are parsed from `*** Add/Update/Delete
 *      File:` / `*** Move to:` headers, with a unified-diff `+++`/`---`
 *      fallback. Other patch dialects are not guessed.
 *    - Tool call/result arguments from a log event are JSON strings; malformed
 *      JSON leaves `arguments` unusable (a raw patch/command string is still
 *      accepted for those two tool families).
 */

import { posix as pathPosix, win32 as pathWin32 } from 'node:path'

export type EvidenceKind = 'read' | 'change' | 'test' | 'other'
export type ToolClass = 'read' | 'change' | 'command' | 'other' | 'unknown'
export type EvidenceOutcome = 'ok' | 'failed' | 'skipped' | 'unknown'
export type AcceptanceStatus = 'not_assessed'

/** A workspace file bound to an event. `digest` is absent unless trusted input supplied it. */
export interface EvidenceFile {
  /** Workspace-relative path, always with `/` separators. */
  relpath: string
  /** Trusted version digest supplied by the caller; never computed or guessed here. */
  digest?: string
}

/** One evidence record for one tool call. */
export interface EvidenceEvent {
  /** Stable de-duplication key: workspace + callId + kind + ordinal. */
  eventKey: string
  callId: string
  /** `tool/call` event sequence (or the result's `sourceEventSeqs[0]`) when present. */
  callSeq?: number
  /** Tool name as reported by the host/call block. */
  tool: string
  toolClass: ToolClass
  kind: EvidenceKind
  outcome: EvidenceOutcome
  /** `outcome === 'ok'`: the tool call completed successfully. Not an acceptance verdict. */
  confirmed: boolean
  /** The call's target is the current workspace (or a command ran in it by default). */
  workspaceBound: boolean
  /** `confirmed && workspaceBound`: the only flag that marks usable workspace evidence. */
  workspaceEvidence: boolean
  /** Always `'not_assessed'`; successful tests do not establish acceptance. */
  acceptance: AcceptanceStatus
  /** True iff `kind === 'test'`. */
  test: boolean
  /** Command tools only: exit status when known; `null` when the result reported no completed exit. */
  exitCode?: number | null
  /** True when a clean command result carried no exit marker and exit 0 was inferred. */
  exitCodeInferred?: boolean
  /** True when the failure was a denial/rejection (sandbox, permission, approval, ...). */
  denied: boolean
  /** Failure/skip/unknown explanation; absent on `ok` events. */
  reason?: string
  /** Command text (clipped) for command tools. */
  command?: string
  /** Concise human/machine-readable summary; carries out-of-scope notes. */
  note: string
  /** Workspace files bound to this event; empty unless `outcome === 'ok'`. */
  files: EvidenceFile[]
  /** Explicit targets not bound for scope reasons (outside roots/workspace, root dir, URL). */
  unbound: string[]
  turn?: number
  step?: number
}

export interface CollectOptions {
  /** Current session workspace root (absolute; relative input resolves as usual). */
  workspaceRoot: string
  /**
   * Additional authorized roots. Paths inside them but outside `workspaceRoot`
   * are allowed but not bound as workspace evidence. Defaults to `[workspaceRoot]`.
   */
  allowedRoots?: readonly string[]
  /** Workspace identity used in `eventKey`; defaults to the normalized workspace root. */
  workspaceId?: string
  /**
   * Optional trusted digests keyed by workspace-relative or absolute path.
   * Never computed here; empty values are ignored.
   */
  digests?: Readonly<Record<string, string>>
}

export interface CollectStats {
  /** Distinct tool calls accepted (call id present and not a sequence duplicate). */
  calls: number
  /** Distinct tool results accepted (first per call id / sequence). */
  results: number
  /** Redundant call sources ignored (same call id or already-used call sequence). */
  duplicateCalls: number
  /** Redundant result sources ignored (same call id or already-used result sequence). */
  duplicateResults: number
  /** Calls/results ignored for a missing or conflicting call id. */
  malformed: number
  /** Results whose call id never had a call. */
  unmatchedResults: number
  /** Calls that never received a result. */
  unpairedCalls: number
}

export interface CollectedEvidence {
  events: EvidenceEvent[]
  /** Unique confirmed workspace files, first-appearance order. */
  files: EvidenceFile[]
  /** Collector-level diagnostics only (malformed/unmatched/conflicting digests); not evidence. */
  notes: string[]
  stats: CollectStats
}

/* ------------------------------------------------------------------ *
 * Tool name mapping
 * ------------------------------------------------------------------ */

const READ_TOOL_NAMES = new Set(['read', 'read_image', 'grep', 'glob'])

const CHANGE_TOOL_NAMES = new Set([
  'write', 'edit', 'apply_patch', 'patch', 'str_replace_editor', 'multi_edit',
  'multi_replace_file_content', 'replace_file_content', 'create_file', 'delete_file',
  'move_file', 'rename_file',
])

const COMMAND_TOOL_NAMES = new Set([
  'pwsh', 'powershell', 'bash', 'sh', 'shell', 'cmd', 'exec', 'run_command',
  'terminal', 'execute_command',
])

const OTHER_TOOL_NAMES = new Set([
  'web_search', 'web_fetch', 'web_image', 'todo_write', 'present', 'skill',
  'ask_user_question', 'subagent', 'subagent_fork', 'subagent_codex', 'workflow',
  'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit',
  'job_output', 'job_kill', 'job_list', 'read_skill', 'write_skill', 'delete_skill',
])

const CALL_BLOCK_TYPES = new Set(['tool-call', 'tool_call', 'tool_use', 'toolUse'])
const RESULT_BLOCK_TYPES = new Set(['tool-result', 'tool_result', 'toolResult'])

function classifyToolClass(lowerName: string, args: Record<string, any> | null): ToolClass {
  if (READ_TOOL_NAMES.has(lowerName)) return 'read'
  if (CHANGE_TOOL_NAMES.has(lowerName)) {
    if (lowerName === 'str_replace_editor' && typeof args?.command === 'string' && args.command.trim().toLowerCase() === 'view') return 'read'
    return 'change'
  }
  if (COMMAND_TOOL_NAMES.has(lowerName)) return 'command'
  if (OTHER_TOOL_NAMES.has(lowerName)) return 'other'
  return 'unknown'
}

/* ------------------------------------------------------------------ *
 * Small value helpers
 * ------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : null
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function pickString(...values: unknown[]): string {
  for (const value of values) if (isNonEmptyString(value)) return value.trim()
  return ''
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return undefined
}

function firstNumber(value: unknown): number | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const n = toFiniteNumber(item)
      if (n !== undefined) return n
    }
    return undefined
  }
  return toFiniteNumber(value)
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text === '' || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, Math.max(0, max - 1))}…`
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

/** Extract visible text from content blocks or a plain string. */
function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
      continue
    }
    const rec = asRecord(block)
    if (rec === null) continue
    if (typeof rec.text === 'string') parts.push(rec.text)
    else if (typeof rec.content === 'string') parts.push(rec.content)
    else if (Array.isArray(rec.content)) parts.push(textOfContent(rec.content))
  }
  return parts.join('\n')
}

/* ------------------------------------------------------------------ *
 * Path handling (lexical only; no filesystem access)
 * ------------------------------------------------------------------ */

interface CollectorContext {
  P: typeof pathPosix
  caseInsensitive: boolean
  workspaceRoot: string
  allowedRoots: string[]
  workspaceKey: string
  digests: Map<string, string>
  fileKey(relpath: string): string
  file(relpath: string): EvidenceFile
  classify(raw: string): PathClass
}

type PathBinding = 'workspace' | 'allowed-outside-workspace' | 'outside-allowed-roots' | 'external-url'

interface PathClass {
  raw: string
  abs?: string
  binding: PathBinding
  /** Workspace-relative path with `/` separators when `binding === 'workspace'`. */
  relpath?: string
}

function normalizeRoot(P: typeof pathPosix, abs: string): string {
  const parsed = P.parse(abs)
  if (abs === parsed.root) return abs
  return abs.replace(/[\\/]+$/, '')
}

function insideRoot(P: typeof pathPosix, root: string, abs: string): { inside: boolean; rel: string } {
  const rel = P.relative(root, abs)
  if (rel === '') return { inside: true, rel: '' }
  if (rel === '..' || rel.startsWith(`..${P.sep}`) || P.isAbsolute(rel)) return { inside: false, rel: '' }
  return { inside: true, rel: rel.split(P.sep).join('/') }
}

function classifyRawPath(P: typeof pathPosix, workspaceRoot: string, allowedRoots: readonly string[], raw: string): PathClass {
  const text = raw.trim()
  if (text === '') return { raw: text, binding: 'outside-allowed-roots' }
  // A URL is never a local workspace file. Windows drive paths (C:\...) do not match `://`.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) return { raw: text, binding: 'external-url' }
  const abs = P.resolve(workspaceRoot, text)
  const inWorkspace = insideRoot(P, workspaceRoot, abs)
  if (inWorkspace.inside) return { raw: text, abs, binding: 'workspace', relpath: inWorkspace.rel }
  for (const root of allowedRoots) {
    if (insideRoot(P, root, abs).inside) return { raw: text, abs, binding: 'allowed-outside-workspace' }
  }
  return { raw: text, abs, binding: 'outside-allowed-roots' }
}

function createContext(options: CollectOptions): CollectorContext {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('collectToolEvidence: options must be an object')
  }
  if (typeof options.workspaceRoot !== 'string' || options.workspaceRoot.trim() === '') {
    throw new TypeError('collectToolEvidence: options.workspaceRoot must be a non-empty string')
  }
  const rootText = options.workspaceRoot.trim()
  // Pick the path dialect from the root itself so Windows-style fixtures behave
  // identically on any platform; on Windows relative roots still use win32.
  const useWin32 = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(rootText) || process.platform === 'win32'
  const P: typeof pathPosix = useWin32 ? pathWin32 : pathPosix
  const caseInsensitive = useWin32
  const workspaceRoot = normalizeRoot(P, P.resolve(rootText))

  const rawAllowed = options.allowedRoots
  if (rawAllowed !== undefined && !Array.isArray(rawAllowed)) {
    throw new TypeError('collectToolEvidence: options.allowedRoots must be an array of strings')
  }
  const allowedRoots: string[] = []
  for (const raw of rawAllowed ?? []) {
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new TypeError('collectToolEvidence: options.allowedRoots must contain non-empty strings')
    }
    const abs = normalizeRoot(P, P.resolve(workspaceRoot, raw.trim()))
    if (!allowedRoots.includes(abs)) allowedRoots.push(abs)
  }

  const workspaceKey = isNonEmptyString(options.workspaceId) ? options.workspaceId.trim() : workspaceRoot

  const digests = new Map<string, string>()
  if (options.digests !== undefined) {
    if (options.digests === null || typeof options.digests !== 'object' || Array.isArray(options.digests)) {
      throw new TypeError('collectToolEvidence: options.digests must be an object mapping paths to digests')
    }
    for (const [rawKey, rawValue] of Object.entries(options.digests)) {
      if (typeof rawValue !== 'string' || rawValue.trim() === '') continue
      if (rawKey.trim() === '') continue
      const cls = classifyRawPath(P, workspaceRoot, allowedRoots, rawKey)
      if (cls.binding !== 'workspace' || cls.relpath === undefined || cls.relpath === '') continue
      const key = caseInsensitive ? cls.relpath.toLowerCase() : cls.relpath
      if (!digests.has(key)) digests.set(key, rawValue.trim())
    }
  }

  const fileKey = (relpath: string): string => caseInsensitive ? relpath.toLowerCase() : relpath
  const file = (relpath: string): EvidenceFile => {
    const digest = digests.get(fileKey(relpath))
    return digest === undefined ? { relpath } : { relpath, digest }
  }
  const classify = (raw: string): PathClass => classifyRawPath(P, workspaceRoot, allowedRoots, raw)

  return { P, caseInsensitive, workspaceRoot, allowedRoots, workspaceKey, digests, fileKey, file, classify }
}

/* ------------------------------------------------------------------ *
 * Tool argument parsing and target extraction
 * ------------------------------------------------------------------ */

interface ParsedArguments {
  args: Record<string, any> | null
  rawText: string
}

function parseArguments(raw: unknown): ParsedArguments {
  if (raw === undefined || raw === null) return { args: null, rawText: '' }
  if (typeof raw === 'string') {
    if (raw.trim() === '') return { args: null, rawText: '' }
    try {
      const parsed = JSON.parse(raw)
      const rec = asRecord(parsed)
      if (rec !== null) return { args: rec, rawText: raw }
    } catch { /* raw text only */ }
    return { args: null, rawText: raw }
  }
  const rec = asRecord(raw)
  if (rec !== null) return { args: rec, rawText: '' }
  return { args: null, rawText: '' }
}

function extractCommand(args: Record<string, any> | null, rawText: string): string {
  if (args !== null) {
    const value = args.command ?? args.cmd ?? args.script ?? args.code
    if (typeof value === 'string') return value.trim()
    if (Array.isArray(value)) return value.filter(part => typeof part === 'string').join(' ').trim()
    if (value !== undefined && value !== null) {
      try { return JSON.stringify(value) } catch { /* ignore */ }
    }
  }
  return rawText.trim()
}

function extractWorkdir(args: Record<string, any> | null): string {
  if (args === null) return ''
  return pickString(args.workdir, args.cwd, args.working_directory, args.workingDirectory)
}

const DIRECT_FILE_FIELDS = ['file_path', 'filePath', 'path', 'file', 'target_file', 'targetFile', 'filename', 'target']
const EXTRA_CHANGE_FIELDS = ['old_path', 'oldPath', 'new_path', 'newPath', 'from', 'to', 'source', 'destination', 'dest']
const CONTAINER_PATH_FIELDS = ['file_path', 'filePath', 'path', 'file', 'target', 'target_file', 'targetFile', 'filename', 'old_path', 'new_path', 'from', 'to', 'source', 'destination']

function collectPathValues(value: unknown, out: string[], depth: number): void {
  if (depth > 2) return
  if (typeof value === 'string') {
    const text = value.trim()
    if (text !== '') out.push(text)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPathValues(item, out, depth + 1)
    return
  }
  const rec = asRecord(value)
  if (rec === null) return
  for (const key of CONTAINER_PATH_FIELDS) {
    const candidate = rec[key]
    if (typeof candidate === 'string' && candidate.trim() !== '') out.push(candidate.trim())
  }
}

/** Parse file targets out of an apply_patch / patch payload. */
function patchTargets(text: string): string[] {
  const out: string[] = []
  const add = (value: string): void => {
    const cleaned = value.trim().replace(/^["']|["']$/g, '')
    if (cleaned !== '' && cleaned !== '/dev/null') out.push(cleaned)
  }
  let sawHeader = false
  for (const line of text.split(/\r?\n/)) {
    let match = /^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/.exec(line)
    if (match !== null) {
      add(match[1])
      sawHeader = true
      continue
    }
    match = /^\*\*\*\s+Move to:\s*(.+?)\s*$/.exec(line)
    if (match !== null) {
      add(match[1])
      sawHeader = true
      continue
    }
    if (sawHeader) continue
    // Unified-diff fallback, only when no apply_patch headers are present.
    match = /^(?:\+\+\+|---)\s+(.+?)\s*$/.exec(line)
    if (match !== null) {
      let path = match[1].split('\t')[0].trim()
      if (path === '/dev/null') continue
      path = path.replace(/^[ab]\//, '')
      add(path)
    }
  }
  return out
}

function extractFileTargets(lowerName: string, args: Record<string, any> | null, rawText: string): string[] {
  const out: string[] = []
  const add = (value: unknown): void => {
    if (typeof value === 'string' && value.trim() !== '') out.push(value.trim())
  }

  if (lowerName === 'apply_patch' || lowerName === 'patch') {
    let patchText = ''
    if (args !== null) {
      for (const key of ['input', 'patch', 'diff']) {
        const value = args[key]
        if (typeof value === 'string' && value.trim() !== '') patchText += (patchText === '' ? '' : '\n') + value
      }
    }
    if (patchText === '' && rawText !== '') patchText = rawText
    for (const target of patchTargets(patchText)) out.push(target)
  }

  if (args !== null) {
    const simpleTool = lowerName === 'read' || lowerName === 'read_image' || lowerName === 'write'
      || lowerName === 'edit' || lowerName === 'str_replace_editor'
    const directFields = simpleTool ? DIRECT_FILE_FIELDS : [...DIRECT_FILE_FIELDS, ...EXTRA_CHANGE_FIELDS]
    for (const key of directFields) add(args[key])
    for (const key of ['files', 'paths', 'edits', 'changes', 'file_paths']) {
      if (args[key] !== undefined) collectPathValues(args[key], out, 0)
    }
  }

  return uniqueStrings(out)
}

function extractSearchScopes(args: Record<string, any> | null): string[] {
  if (args === null) return []
  const out: string[] = []
  for (const key of ['path', 'dir', 'directory', 'root', 'search_path', 'searchPath']) {
    if (typeof args[key] === 'string' && args[key].trim() !== '') out.push(args[key].trim())
  }
  return uniqueStrings(out)
}

function extractSearchFiles(args: Record<string, any> | null): string[] {
  if (args === null) return []
  const out: string[] = []
  for (const key of ['file', 'file_path', 'filePath']) {
    if (typeof args[key] === 'string' && args[key].trim() !== '') out.push(args[key].trim())
  }
  for (const key of ['files', 'file_paths']) {
    if (args[key] !== undefined) collectPathValues(args[key], out, 0)
  }
  return uniqueStrings(out)
}

/* ------------------------------------------------------------------ *
 * Test-command heuristic
 * ------------------------------------------------------------------ */

const NODE_TEST_ANYWHERE = /\bnode(?:\.exe)?['"]?\s+(?:--[\w-]+\s+)*(?:--test\b|(?:\.?[\\/])?tests?[\\/]|[^\s]*\.(?:test|spec)\.[cm]?[jt]s\b)/i

function isTestCommand(command: string): boolean {
  if (command.trim() === '') return false
  // Catches node test invocations embedded in a wrapper such as `& 'C:\...\node.exe' test\x.mjs`.
  if (NODE_TEST_ANYWHERE.test(command)) return true

  for (const rawSegment of command.split(/&&|\|\||[;\n|]/)) {
    let segment = rawSegment.trim()
    segment = segment.replace(/^[(&]\s*/, '').replace(/\)\s*$/, '').trim().toLowerCase()
    // Leading env assignments / common wrappers.
    segment = segment.replace(/^(?:[a-z_][\w]*=\S*\s+)+/i, '')
    segment = segment.replace(/^(?:timeout\s+\S+\s+|env\s+|sudo\s+|nohup\s+|time\s+)+/i, '')
    segment = segment.replace(/^(?:npx|pnpm\s+exec|pnpm\s+dlx|yarn\s+exec|yarn\s+dlx|bunx|corepack)\s+/i, '')
    if (segment === '') continue

    if (/^(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:run\s+)?test(?::[\w:-]+)?(?:\s|$)/.test(segment)) return true
    if (/^(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:run\s+)?(?:vitest|jest|mocha|ava|tap|playwright\s+test)(?:\s|$)/.test(segment)) return true
    if (/^(?:vitest|jest|mocha|ava|tap|pytest|py\.test|phpunit|rspec|bats|ctest|playwright\s+test)(?:\s|$)/.test(segment)) return true
    if (/^(?:go\s+test|cargo\s+(?:test|nextest)|dotnet\s+test|bun\s+test|deno\s+test|python(?:3)?\s+-m\s+(?:pytest|unittest)|mvn\s+(?:-\S+\s+)*test|(?:gradle|gradlew|\.\/gradlew)\s+(?:-\S+\s+)*test|make\s+test|just\s+test)(?:\s|$)/.test(segment)) return true
    if (/^(?:node|node\.exe|tsx|ts-node|deno|bun)\s+/.test(segment)
      && /(?:^|\s)--test(?:\s|$)|(?:^|\s)(?:\.?[\\/])?tests?[\\/]|\.(?:test|spec)\.[cm]?[jt]s(?:\s|$)/.test(segment)) return true
  }
  return false
}

/* ------------------------------------------------------------------ *
 * Input record extraction
 * ------------------------------------------------------------------ */

interface CallIdInfo {
  callId: string
  conflict: boolean
}

function callIdFrom(values: readonly unknown[]): CallIdInfo {
  const ids: string[] = []
  for (const value of values) {
    if (!isNonEmptyString(value)) continue
    const text = value.trim()
    if (!ids.includes(text)) ids.push(text)
  }
  if (ids.length === 0) return { callId: '', conflict: false }
  if (ids.length > 1) return { callId: '', conflict: true }
  return { callId: ids[0], conflict: false }
}

function errorInfoOf(error: unknown): { text: string; code: string } {
  if (typeof error === 'string') return { text: error.trim(), code: '' }
  const rec = asRecord(error)
  if (rec === null) return { text: '', code: '' }
  const texts: string[] = []
  const codes: string[] = []
  const addText = (value: unknown): void => {
    if (typeof value === 'string' && value.trim() !== '' && !texts.includes(value.trim())) texts.push(value.trim())
  }
  const addCode = (value: unknown): void => {
    if (typeof value === 'string' && value.trim() !== '' && !codes.includes(value.trim())) codes.push(value.trim())
  }
  addText(rec.message)
  addText(rec.reason)
  addText(rec.code)
  addText(rec.name)
  addCode(rec.code)
  addCode(rec.name)
  addCode(rec.reason)
  const info = asRecord(rec.info)
  if (info !== null) {
    addText(info.message)
    addText(info.reason)
    addCode(info.code)
    addCode(info.name)
  }
  return { text: texts.join(' | '), code: codes.join(' ') }
}

interface CallRecord {
  callId: string
  name: string
  args: Record<string, any> | null
  rawText: string
  callSeq?: number
  turn?: number
  step?: number
}

interface ResultRecord {
  callId: string
  isError: boolean
  hasError: boolean
  errorText: string
  errorCode: string
  content: string
  raw: unknown
  data: Record<string, any> | null
  message: Record<string, any> | null
  sourceSeq?: number
  turn?: number
  step?: number
}

/* ------------------------------------------------------------------ *
 * Result disposition (before workspace binding)
 * ------------------------------------------------------------------ */

interface ResultDisposition {
  outcome: 'ok' | 'failed' | 'unknown'
  denied: boolean
  incomplete: boolean
  reason?: string
  exitCode?: number | null
  exitCodeInferred?: boolean
}

function lastExitMarker(text: string): number | undefined {
  const re = /^\[exit code:\s*(-?\d+)\]\s*$/gm
  let last: RegExpExecArray | null = null
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) last = match
  return last === null ? undefined : Number(last[1])
}

function readExitCode(result: ResultRecord): number | null | undefined {
  const candidates: unknown[] = []
  const push = (value: unknown): void => {
    if (value !== undefined) candidates.push(value)
  }
  const raw = asRecord(result.raw)
  const data = result.data
  const message = result.message
  push(raw?.value?.exitCode)
  push(raw?.exitCode)
  push(raw?.exit_code)
  push(raw?.meta?.exitCode)
  push(raw?.meta?.exit_code)
  push(data?.value?.exitCode)
  push(data?.exitCode)
  push(data?.exit_code)
  push(data?.meta?.exitCode)
  push(data?.meta?.exit_code)
  push(data?.result?.exitCode)
  push(data?.result?.value?.exitCode)
  push(message?.value?.exitCode)
  push(message?.exitCode)
  push(message?.exit_code)
  push(message?.meta?.exitCode)
  push(message?.meta?.exit_code)
  for (const candidate of candidates) {
    if (candidate === null) return null
    const n = toFiniteNumber(candidate)
    if (n !== undefined) return n
  }
  return undefined
}

function evaluateResult(toolClass: ToolClass, result: ResultRecord | undefined, runInBackground: boolean): ResultDisposition {
  if (result === undefined) {
    return { outcome: 'unknown', denied: false, incomplete: false, reason: 'no matching tool result' }
  }
  const text = result.content
  const isCommand = toolClass === 'command'
  const denialMarker = /\[sandbox:\s*file access denied\b/i.test(text)
  const runnerFailedMarker = /\[sandbox:\s*the sandbox runner itself failed\b/i.test(text)
  const denialError = /(?:denied|deny|rejected|forbidden|permission|unauthori[sz]ed|approval)/i.test(`${result.errorCode} ${result.errorText}`)
  const denialContent = denialMarker || /(?:permission|access|approval)\s+denied|not permitted|拒绝访问|权限不足|请求被拒绝/i.test(text)
  const rawFailed = result.isError || result.hasError || result.errorText !== '' || result.errorCode !== ''

  if (!isCommand) {
    const markerFailed = denialMarker || runnerFailedMarker
    if (!rawFailed && !markerFailed) return { outcome: 'ok', denied: false, incomplete: false }
    const denied = denialError || denialContent || denialMarker
    let reason = result.errorText
    if (reason === '') {
      reason = denialMarker || denialContent
        ? 'denied'
        : runnerFailedMarker
          ? 'sandbox runner failed'
          : text.trim() !== ''
            ? `tool reported failure: ${oneLine(text, 160)}`
            : 'tool reported failure'
    }
    return { outcome: 'failed', denied, incomplete: false, reason: clip(reason, 400) }
  }

  // Command tools: DSH reports non-zero exits as ordinary results plus a
  // `[exit code: N]` marker rather than `isError`. Read explicit metadata first,
  // then the model-facing markers, then infer a clean exit 0.
  const explicitExit = readExitCode(result)
  const exitMarker = lastExitMarker(text)
  const timedOut = /^\[timed out after \d+ms\]\s*$/im.test(text)
  const stopped = /^\[stopped:\s*[^\]]+\]\s*$/im.test(text)
  const killed = /^\[killed by signal:\s*[^\]]+\]\s*$/im.test(text)
  const backgroundMarker = /^\[still running after \d+ms;[^\]]*\]\s*$/im.test(text) || /moved to background job\s+\S+/i.test(text)
  const background = runInBackground || backgroundMarker
  const markerFailed = denialMarker || runnerFailedMarker || timedOut || stopped || killed || (exitMarker !== undefined && exitMarker !== 0)
  const failed = rawFailed || markerFailed
  const resolved: number | undefined = explicitExit !== undefined && explicitExit !== null ? explicitExit : exitMarker
  const exitValue: number | null = resolved !== undefined ? resolved : null

  if (failed) {
    const denied = denialError || denialContent || denialMarker
    let reason = result.errorText
    if (reason === '') {
      reason = denialMarker
        ? 'denied by sandbox'
        : runnerFailedMarker
          ? 'sandbox runner failed'
          : timedOut
            ? 'timed out'
            : stopped
              ? 'stopped'
              : killed
                ? 'killed by signal'
                : exitMarker !== undefined
                  ? `exit code ${exitMarker}`
                  : explicitExit !== undefined && explicitExit !== null
                    ? `exit code ${explicitExit}`
                    : text.trim() !== ''
                      ? `tool reported failure: ${oneLine(text, 160)}`
                      : 'tool reported failure'
    }
    return { outcome: 'failed', denied, incomplete: false, reason: clip(reason, 400), exitCode: exitValue, exitCodeInferred: false }
  }
  if (background) {
    return { outcome: 'unknown', denied: false, incomplete: true, reason: 'command did not complete (background/promoted)', exitCode: exitValue, exitCodeInferred: false }
  }
  if (resolved === undefined) {
    if (explicitExit === null) {
      return { outcome: 'unknown', denied: false, incomplete: false, reason: 'command exit status unknown', exitCode: null, exitCodeInferred: false }
    }
    // A clean command result carries no exit marker in DSH; infer 0 and flag it.
    return { outcome: 'ok', denied: false, incomplete: false, exitCode: 0, exitCodeInferred: true }
  }
  if (resolved !== 0) {
    return { outcome: 'failed', denied: false, incomplete: false, reason: `exit code ${resolved}`, exitCode: resolved, exitCodeInferred: false }
  }
  return { outcome: 'ok', denied: false, incomplete: false, exitCode: resolved, exitCodeInferred: false }
}

/* ------------------------------------------------------------------ *
 * Event assembly
 * ------------------------------------------------------------------ */

function buildNote(input: {
  toolName: string
  toolClass: ToolClass
  kind: EvidenceKind
  command: string
  targetDesc: string
  outcome: EvidenceOutcome
  disp: ResultDisposition
  files: EvidenceFile[]
  unbound: string[]
  unboundReasons: string[]
  isSearch: boolean
}): string {
  const { toolName, toolClass, kind, command, targetDesc, outcome, disp, files, unbound, unboundReasons, isSearch } = input
  let head = toolName === '' ? '(unnamed tool)' : toolName
  if (toolClass === 'command') {
    const label = kind === 'test' ? 'test' : 'command'
    head += command !== '' ? ` ${label} "${oneLine(command, 140)}"` : ` ${label}`
  } else if (targetDesc !== '') {
    head += ` ${targetDesc}`
  } else if (toolClass === 'read' || toolClass === 'change') {
    head += ' (no target)'
  }

  let tail: string
  if (outcome === 'ok') {
    tail = 'ok'
    if (toolClass === 'command') {
      if (disp.exitCodeInferred === true) tail += ' (exit 0 inferred)'
      else if (typeof disp.exitCode === 'number') tail += ` (exit ${disp.exitCode})`
    }
    if (kind === 'test') tail += '; test command succeeded, acceptance not assessed'
    if (toolClass === 'unknown') tail += '; unknown tool, no workspace binding'
    else if (toolClass === 'other') tail += '; no workspace file binding'
    if (isSearch && files.length === 0 && unbound.length === 0) tail += '; search scope only, matched files not bound'
    if (!isSearch && (toolClass === 'read' || toolClass === 'change') && files.length === 0 && unbound.length === 0) {
      tail += '; no workspace file target identified'
    }
  } else if (outcome === 'failed') {
    tail = `failed: ${disp.reason ?? 'tool reported failure'}`
    if (disp.denied) tail += ' (denied)'
    if (kind === 'test') tail += '; test did not pass, acceptance not assessed'
    if (toolClass === 'unknown') tail += '; unknown tool, no workspace binding'
  } else if (outcome === 'skipped') {
    tail = 'skipped: not bound to workspace'
    if (kind === 'test') tail += '; acceptance not assessed'
  } else {
    tail = disp.incomplete
      ? 'unknown: command did not complete (background/promoted)'
      : `unknown: ${disp.reason ?? 'no matching tool result'}`
    if (kind === 'test') tail += '; acceptance not assessed'
  }

  if (unbound.length > 0) {
    tail += `; unbound: ${unbound.map(path => oneLine(path, 100)).join(', ')}`
    if (unboundReasons.length > 0) tail += ` (${unboundReasons.join('; ')})`
  }
  return clip(`${head} -> ${tail}`, 700)
}

function buildEvent(call: CallRecord, result: ResultRecord | undefined, ctx: CollectorContext): EvidenceEvent {
  const toolName = call.name.trim()
  const lowerName = toolName.toLowerCase()
  const args = call.args
  const toolClass = classifyToolClass(lowerName, args)
  const command = toolClass === 'command' ? extractCommand(args, call.rawText) : ''
  const runInBackground = toolClass === 'command' && (args?.run_in_background === true || args?.runInBackground === true)
  const kind: EvidenceKind = toolClass === 'read' || toolClass === 'change'
    ? toolClass
    : toolClass === 'command' && isTestCommand(command)
      ? 'test'
      : 'other'
  const disp = evaluateResult(toolClass, result, runInBackground)
  const isSearch = lowerName === 'grep' || lowerName === 'glob'

  let outcome: EvidenceOutcome = disp.outcome
  let workspaceBound = false
  let files: EvidenceFile[] = []
  let unbound: string[] = []
  const unboundReasons: string[] = []
  let targetDesc = ''
  const addReason = (reason: string): void => {
    if (!unboundReasons.includes(reason)) unboundReasons.push(reason)
  }
  const reasonForClass = (cls: PathClass): string => {
    if (cls.binding === 'allowed-outside-workspace') return 'outside workspace root (allowed root)'
    if (cls.binding === 'external-url') return 'external URL, not a workspace file'
    if (cls.binding === 'workspace') return 'workspace root is a directory, not a file'
    return 'outside allowed roots'
  }

  if (toolClass === 'read' || toolClass === 'change') {
    if (isSearch) {
      const scopes = extractSearchScopes(args)
      const explicitFiles = extractSearchFiles(args)
      const scopeClasses = scopes.map(scope => ctx.classify(scope))
      const fileClasses = explicitFiles.map(target => ctx.classify(target))
      let scopeBound = scopes.length === 0 && explicitFiles.length === 0
      const scopeUnbound: string[] = []
      for (const cls of scopeClasses) {
        if (cls.binding === 'workspace') scopeBound = true
        else {
          scopeUnbound.push(cls.raw)
          addReason(reasonForClass(cls))
        }
      }
      const bound: EvidenceFile[] = []
      const seen = new Set<string>()
      let anyWorkspaceFile = false
      for (const cls of fileClasses) {
        if (cls.binding === 'workspace' && cls.relpath !== undefined && cls.relpath !== '') {
          anyWorkspaceFile = true
          const key = ctx.fileKey(cls.relpath)
          if (!seen.has(key)) {
            seen.add(key)
            bound.push(ctx.file(cls.relpath))
          }
        } else {
          unbound.push(cls.raw)
          addReason(reasonForClass(cls))
        }
      }
      workspaceBound = scopeBound || anyWorkspaceFile
      const displayScopes = scopeClasses.map((cls, index) => cls.binding === 'workspace' ? (cls.relpath === '' ? '.' : cls.relpath ?? scopes[index]) : scopes[index])
      const displayFiles = fileClasses.map((cls, index) => cls.binding === 'workspace' && cls.relpath !== undefined && cls.relpath !== '' ? cls.relpath : explicitFiles[index])
      const scopeDesc = displayScopes.length > 0 ? displayScopes.join(', ') : '[workspace]'
      targetDesc = explicitFiles.length > 0 ? `${scopeDesc} (files: ${displayFiles.join(', ')})` : scopeDesc
      if (outcome === 'ok') {
        if (workspaceBound) {
          files = bound
          unbound = uniqueStrings([...scopeUnbound, ...unbound])
        } else {
          outcome = 'skipped'
          files = []
          unbound = uniqueStrings([...scopeUnbound, ...unbound])
        }
      } else {
        files = []
        // In-workspace explicit files are simply unconfirmed; unbound keeps
        // only the targets excluded for scope reasons (plus out-of-scope scope).
        unbound = uniqueStrings([...scopeUnbound, ...unbound])
      }
    } else {
      const rawTargets = extractFileTargets(lowerName, args, call.rawText)
      const classes = rawTargets.map(target => ctx.classify(target))
      const bound: EvidenceFile[] = []
      const seen = new Set<string>()
      let anyWorkspaceFile = false
      for (const cls of classes) {
        if (cls.binding === 'workspace' && cls.relpath !== undefined && cls.relpath !== '') {
          anyWorkspaceFile = true
          const key = ctx.fileKey(cls.relpath)
          if (!seen.has(key)) {
            seen.add(key)
            bound.push(ctx.file(cls.relpath))
          }
        } else {
          unbound.push(cls.raw)
          addReason(reasonForClass(cls))
        }
      }
      workspaceBound = anyWorkspaceFile
      // Show relative paths for in-workspace targets and raw paths only for
      // out-of-scope ones; notes must not expose absolute workspace paths needlessly.
      targetDesc = classes.map((cls, index) => cls.binding === 'workspace' && cls.relpath !== undefined && cls.relpath !== '' ? cls.relpath : rawTargets[index]).join(', ')
      if (outcome === 'ok') {
        if (rawTargets.length === 0) {
          files = []
          unbound = []
        } else if (!anyWorkspaceFile) {
          outcome = 'skipped'
          files = []
          unbound = uniqueStrings(unbound)
        } else {
          files = bound
          unbound = uniqueStrings(unbound)
        }
      } else if (outcome === 'failed') {
        files = []
        unbound = uniqueStrings(unbound)
      } else {
        files = []
        unbound = uniqueStrings(unbound)
      }
    }
  } else if (toolClass === 'command') {
    const workdirRaw = extractWorkdir(args)
    let workdirBound = true
    if (workdirRaw !== '') {
      const cls = ctx.classify(workdirRaw)
      if (cls.binding !== 'workspace') {
        workdirBound = false
        unbound.push(cls.raw)
        addReason(reasonForClass(cls))
      }
    }
    workspaceBound = workdirBound
    if (outcome === 'ok' && !workdirBound) {
      outcome = 'skipped'
      files = []
      unbound = uniqueStrings(unbound)
    } else {
      files = []
      unbound = uniqueStrings(unbound)
    }
  } else {
    workspaceBound = false
    files = []
    unbound = []
  }

  let reason = disp.reason
  if (outcome === 'skipped' && reason === undefined) {
    reason = unboundReasons.length > 0 ? unboundReasons.join('; ') : 'target not bound to workspace'
  }
  if (outcome === 'unknown' && disp.incomplete && reason === undefined) {
    reason = 'command did not complete (background/promoted)'
  }
  if (outcome === 'ok') reason = undefined

  const confirmed = outcome === 'ok'
  const workspaceEvidence = confirmed && workspaceBound
  const test = kind === 'test'
  const callSeq = call.callSeq ?? result?.sourceSeq
  const turn = call.turn ?? result?.turn
  const step = call.step ?? result?.step

  const note = buildNote({
    toolName, toolClass, kind, command, targetDesc, outcome, disp, files, unbound, unboundReasons, isSearch,
  })

  return {
    eventKey: `${ctx.workspaceKey}|${call.callId}|${kind}|1`,
    callId: call.callId,
    ...(callSeq !== undefined ? { callSeq } : {}),
    tool: toolName,
    toolClass,
    kind,
    outcome,
    confirmed,
    workspaceBound,
    workspaceEvidence,
    acceptance: 'not_assessed',
    test,
    ...(disp.exitCode !== undefined ? { exitCode: disp.exitCode } : {}),
    ...(disp.exitCodeInferred === true ? { exitCodeInferred: true } : {}),
    denied: disp.denied,
    ...(reason !== undefined && reason !== '' ? { reason: clip(reason, 400) } : {}),
    ...(command !== '' ? { command: clip(command, 2000) } : {}),
    note,
    files,
    unbound,
    ...(turn !== undefined ? { turn } : {}),
    ...(step !== undefined ? { step } : {}),
  }
}

/* ------------------------------------------------------------------ *
 * Public entry point
 * ------------------------------------------------------------------ */

/**
 * Collect auditable tool evidence from public messages / session events.
 *
 * @param messages - mixed DSH session events and/or conversation messages.
 * @param options - workspace root, optional allowed roots, workspace id, and
 *   optional caller-trusted digests.
 * @returns events in first-call order, unique confirmed workspace files,
 *   collector diagnostics, and pairing/dedup counters.
 */
export function collectToolEvidence(messages: readonly unknown[], options: CollectOptions): CollectedEvidence {
  if (!Array.isArray(messages)) throw new TypeError('collectToolEvidence: messages must be an array')
  const ctx = createContext(options)

  const calls = new Map<string, CallRecord>()
  const callOrder: string[] = []
  const results = new Map<string, ResultRecord>()
  const seenCallSeqs = new Set<number>()
  const seenResultSeqs = new Set<number>()
  const seenResultSourceSeqs = new Set<number>()
  const notes: string[] = []
  const stats: CollectStats = {
    calls: 0,
    results: 0,
    duplicateCalls: 0,
    duplicateResults: 0,
    malformed: 0,
    unmatchedResults: 0,
    unpairedCalls: 0,
  }

  const addNote = (text: string): void => {
    if (notes.length < 100) notes.push(text)
  }

  const addCall = (input: {
    callIdInfo: CallIdInfo
    name: string
    argsRaw: unknown
    callSeq?: number
    turn?: number
    step?: number
  }): void => {
    if (input.callIdInfo.conflict) {
      stats.malformed += 1
      addNote('tool call with conflicting call ids ignored')
      return
    }
    const callId = input.callIdInfo.callId
    if (callId === '') {
      stats.malformed += 1
      addNote('tool call without callId ignored')
      return
    }
    const parsed = parseArguments(input.argsRaw)
    const existing = calls.get(callId)
    if (existing !== undefined) {
      stats.duplicateCalls += 1
      if (existing.name === '' && input.name.trim() !== '') existing.name = input.name.trim()
      if (existing.args === null && parsed.args !== null) {
        existing.args = parsed.args
        existing.rawText = parsed.rawText
      }
      if (input.callSeq !== undefined) {
        if (existing.callSeq === undefined) {
          if (seenCallSeqs.has(input.callSeq)) {
            addNote(`tool call "${callId}" reuses call sequence ${input.callSeq}; sequence not attached`)
          } else {
            existing.callSeq = input.callSeq
            seenCallSeqs.add(input.callSeq)
          }
        } else if (existing.callSeq !== input.callSeq) {
          // A compression/rewrite copy with a fresh sequence must not make room
          // for another call to reuse that sequence.
          seenCallSeqs.add(input.callSeq)
        }
      }
      if (existing.turn === undefined && input.turn !== undefined) existing.turn = input.turn
      if (existing.step === undefined && input.step !== undefined) existing.step = input.step
      return
    }
    if (input.callSeq !== undefined && seenCallSeqs.has(input.callSeq)) {
      stats.duplicateCalls += 1
      addNote(`tool call "${callId}" reuses call sequence ${input.callSeq}; ignored as a compression duplicate`)
      return
    }
    const record: CallRecord = {
      callId,
      name: input.name.trim(),
      args: parsed.args,
      rawText: parsed.rawText,
      ...(input.callSeq !== undefined ? { callSeq: input.callSeq } : {}),
      ...(input.turn !== undefined ? { turn: input.turn } : {}),
      ...(input.step !== undefined ? { step: input.step } : {}),
    }
    calls.set(callId, record)
    callOrder.push(callId)
    if (input.callSeq !== undefined) seenCallSeqs.add(input.callSeq)
  }

  const submitResult = (input: {
    callIdInfo: CallIdInfo
    content: string
    raw: unknown
    data: Record<string, any> | null
    message: Record<string, any> | null
    explicitError?: unknown
    isError?: boolean
    sourceSeq?: number
    resultSeq?: number
    turn?: number
    step?: number
  }): void => {
    if (input.callIdInfo.conflict) {
      stats.malformed += 1
      addNote('tool result with conflicting call ids ignored')
      return
    }
    const callId = input.callIdInfo.callId
    if (callId === '') {
      stats.malformed += 1
      addNote('tool result without callId ignored')
      return
    }
    if (results.has(callId)) {
      stats.duplicateResults += 1
      return
    }
    if (input.resultSeq !== undefined && seenResultSeqs.has(input.resultSeq)) {
      stats.duplicateResults += 1
      return
    }
    if (input.sourceSeq !== undefined && seenResultSourceSeqs.has(input.sourceSeq)) {
      stats.duplicateResults += 1
      return
    }

    const rawRecord = asRecord(input.raw)
    const errorCandidates: unknown[] = [
      input.explicitError,
      input.data?.error,
      input.message?.error,
      input.message?.source?.error,
      rawRecord?.error,
      rawRecord?.result?.error,
      rawRecord?.data?.error,
    ]
    const errorTexts: string[] = []
    const errorCodes: string[] = []
    const seenErrors = new Set<unknown>()
    let hasError = false
    for (const candidate of errorCandidates) {
      if (candidate === undefined || candidate === null || candidate === '') continue
      hasError = true
      if (typeof candidate === 'object') {
        if (seenErrors.has(candidate)) continue
        seenErrors.add(candidate)
      }
      const info = errorInfoOf(candidate)
      if (info.text !== '' && !errorTexts.includes(info.text)) errorTexts.push(info.text)
      if (info.code !== '' && !errorCodes.includes(info.code)) errorCodes.push(info.code)
    }
    const isErrorFlag = input.isError === true
      || input.message?.isError === true || input.message?.is_error === true
      || input.data?.isError === true || input.data?.is_error === true
      || rawRecord?.isError === true || rawRecord?.is_error === true
    const record: ResultRecord = {
      callId,
      isError: isErrorFlag,
      hasError: isErrorFlag || hasError,
      errorText: errorTexts.join(' | '),
      errorCode: errorCodes.join(' '),
      content: input.content,
      raw: input.raw,
      data: input.data,
      message: input.message,
      ...(input.sourceSeq !== undefined ? { sourceSeq: input.sourceSeq } : {}),
      ...(input.turn !== undefined ? { turn: input.turn } : {}),
      ...(input.step !== undefined ? { step: input.step } : {}),
    }
    results.set(callId, record)
    if (input.resultSeq !== undefined) seenResultSeqs.add(input.resultSeq)
    if (input.sourceSeq !== undefined) seenResultSourceSeqs.add(input.sourceSeq)
  }

  const looksLikeResultMessage = (value: Record<string, any>): boolean => {
    if (isNonEmptyString(value.toolCallId) || isNonEmptyString(value.tool_call_id) || isNonEmptyString(value.toolUseId)) return true
    const source = asRecord(value.source)
    if (source?.kind === 'tool' && isNonEmptyString(source.callId)) return true
    return value.role === 'tool'
  }

  const looksLikeMessage = (value: Record<string, any>): boolean => {
    if (typeof value.role === 'string') return true
    if (Array.isArray(value.content)) return true
    if (Array.isArray(value.toolCalls) || Array.isArray(value.tool_calls)) return true
    return looksLikeResultMessage(value)
  }

  const handleCallEvent = (item: Record<string, any>): void => {
    const data = asRecord(item.data) ?? item
    const callIdInfo = callIdFrom([data.callId, data.toolCallId, data.call_id])
    const name = pickString(data.name, data.toolName, data.tool)
    const argsRaw = data.arguments ?? data.args ?? data.input
    const callSeq = toFiniteNumber(item.seq)
      ?? toFiniteNumber(data.callSeq)
      ?? (data.seq !== undefined ? toFiniteNumber(data.seq) : undefined)
    addCall({
      callIdInfo,
      name,
      argsRaw,
      ...(callSeq !== undefined ? { callSeq } : {}),
      ...(toFiniteNumber(data.turn) ?? toFiniteNumber(item.turn)) !== undefined ? { turn: toFiniteNumber(data.turn) ?? toFiniteNumber(item.turn) } : {},
      ...(toFiniteNumber(data.step) ?? toFiniteNumber(item.step)) !== undefined ? { step: toFiniteNumber(data.step) ?? toFiniteNumber(item.step) } : {},
    })
  }

  const handleCallBlock = (block: Record<string, any>, message: Record<string, any> | null): void => {
    const fn = asRecord(block.function)
    const callIdInfo = callIdFrom([block.id, block.callId, block.toolCallId, block.tool_call_id, block.tool_use_id])
    const name = pickString(block.name, fn?.name, block.toolName, block.tool)
    const argsRaw = block.arguments ?? block.input ?? block.args ?? fn?.arguments ?? fn?.input
    const turn = toFiniteNumber(block.turn) ?? toFiniteNumber(message?.turn)
    const step = toFiniteNumber(block.step) ?? toFiniteNumber(message?.step)
    addCall({
      callIdInfo,
      name,
      argsRaw,
      ...(turn !== undefined ? { turn } : {}),
      ...(step !== undefined ? { step } : {}),
    })
  }

  const handleResultEvent = (item: Record<string, any>): void => {
    const data = asRecord(item.data) ?? item
    const message = asRecord(data.message) ?? asRecord(item.message) ?? data
    const messageSource = asRecord(message.source)
    const sourceSeqs = Array.isArray(data.sourceEventSeqs)
      ? data.sourceEventSeqs
      : Array.isArray(item.sourceEventSeqs)
        ? item.sourceEventSeqs
        : Array.isArray(message.sourceEventSeqs)
          ? message.sourceEventSeqs
          : undefined
    const callIdInfo = callIdFrom([
      message.toolCallId, message.tool_call_id, message.toolUseId,
      messageSource?.callId,
      data.callId, data.toolCallId, data.tool_call_id,
    ])
    const content = textOfContent(message.content ?? data.content ?? data.result?.content)
    const turn = toFiniteNumber(data.turn) ?? toFiniteNumber(item.turn)
    const step = toFiniteNumber(data.step) ?? toFiniteNumber(item.step)
    submitResult({
      callIdInfo,
      content,
      raw: item,
      data,
      message,
      explicitError: data.error ?? message.error ?? data.result?.error,
      isError: message.isError === true || message.is_error === true || data.isError === true,
      ...(firstNumber(sourceSeqs) !== undefined ? { sourceSeq: firstNumber(sourceSeqs) } : {}),
      ...(toFiniteNumber(item.seq) !== undefined ? { resultSeq: toFiniteNumber(item.seq) } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(step !== undefined ? { step } : {}),
    })
  }

  const handleResultMessage = (message: Record<string, any>): void => {
    const source = asRecord(message.source)
    const callIdInfo = callIdFrom([
      message.toolCallId, message.tool_call_id, message.toolUseId, message.callId, source?.callId,
    ])
    const content = textOfContent(message.content ?? message.result ?? message.output)
    const sourceSeq = firstNumber(message.sourceEventSeqs ?? source?.sourceEventSeqs)
    const turn = toFiniteNumber(message.turn)
    const step = toFiniteNumber(message.step)
    submitResult({
      callIdInfo,
      content,
      raw: message,
      data: message,
      message,
      explicitError: message.error,
      isError: message.isError === true || message.is_error === true,
      ...(sourceSeq !== undefined ? { sourceSeq } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(step !== undefined ? { step } : {}),
    })
  }

  const handleResultBlock = (block: Record<string, any>, message: Record<string, any> | null): void => {
    const blockSource = asRecord(block.source)
    const messageSource = asRecord(message?.source)
    const primaryIds = [block.toolCallId, block.tool_call_id, block.tool_use_id, block.callId, blockSource?.callId]
    const ownIds = primaryIds.filter(isNonEmptyString)
    const fallbackIds = [message?.toolCallId, message?.tool_call_id, message?.toolUseId, messageSource?.callId]
    const callIdInfo = callIdFrom(ownIds.length > 0 ? ownIds : isNonEmptyString(block.id) ? [block.id] : fallbackIds)
    const content = textOfContent(block.content ?? block.result ?? block.output ?? block.text)
    const isErrorFlag = block.isError === true || block.is_error === true
      || ((block.isError === undefined && block.is_error === undefined) && (message?.isError === true || message?.is_error === true))
    const sourceSeq = firstNumber(block.sourceEventSeqs ?? message?.sourceEventSeqs ?? messageSource?.sourceEventSeqs)
    const turn = toFiniteNumber(block.turn) ?? toFiniteNumber(message?.turn)
    const step = toFiniteNumber(block.step) ?? toFiniteNumber(message?.step)
    submitResult({
      callIdInfo,
      content,
      raw: block,
      data: block,
      message: message ?? block,
      explicitError: block.error ?? message?.error,
      isError: isErrorFlag,
      ...(sourceSeq !== undefined ? { sourceSeq } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(step !== undefined ? { step } : {}),
    })
  }

  const processMessage = (message: Record<string, any>): void => {
    const messageIsResult = looksLikeResultMessage(message)
    if (messageIsResult) handleResultMessage(message)

    if (Array.isArray(message.content)) {
      for (const rawBlock of message.content) {
        const block = asRecord(rawBlock)
        if (block === null) continue
        const type = typeof block.type === 'string' ? block.type : ''
        if (CALL_BLOCK_TYPES.has(type)) handleCallBlock(block, message)
        else if (!messageIsResult && RESULT_BLOCK_TYPES.has(type)) handleResultBlock(block, message)
      }
    }

    const toolCalls = Array.isArray(message.toolCalls)
      ? message.toolCalls
      : Array.isArray(message.tool_calls)
        ? message.tool_calls
        : null
    if (toolCalls !== null) {
      for (const rawCall of toolCalls) {
        const call = asRecord(rawCall)
        if (call !== null) handleCallBlock(call, message)
      }
    }
  }

  const processNode = (node: unknown): void => {
    const obj = asRecord(node)
    if (obj === null) return
    const type = typeof obj.type === 'string' ? obj.type : ''
    if (type === 'tool/call') {
      handleCallEvent(obj)
      return
    }
    if (type === 'tool/result') {
      handleResultEvent(obj)
      return
    }
    if (CALL_BLOCK_TYPES.has(type)) {
      handleCallBlock(obj, null)
      return
    }
    if (RESULT_BLOCK_TYPES.has(type)) {
      handleResultBlock(obj, null)
      return
    }

    const candidates: Record<string, any>[] = []
    const addCandidate = (value: unknown): void => {
      const record = asRecord(value)
      if (record !== null && !candidates.includes(record)) candidates.push(record)
    }
    if (looksLikeMessage(obj)) addCandidate(obj)
    addCandidate(obj.message)
    const data = asRecord(obj.data)
    addCandidate(data?.message)
    if (data !== null && looksLikeMessage(data)) addCandidate(data)
    for (const candidate of candidates) processMessage(candidate)
  }

  for (const item of messages) processNode(item)

  stats.calls = calls.size
  stats.results = results.size
  for (const callId of callOrder) {
    if (!results.has(callId)) stats.unpairedCalls += 1
  }
  for (const callId of results.keys()) {
    if (!calls.has(callId)) {
      stats.unmatchedResults += 1
      addNote(`tool result for "${callId}" has no matching tool call; ignored`)
    }
  }

  const events: EvidenceEvent[] = []
  for (const callId of callOrder) {
    const call = calls.get(callId)
    if (call === undefined) continue
    events.push(buildEvent(call, results.get(callId), ctx))
  }

  const fileMap = new Map<string, { relpath: string; digests: Set<string> }>()
  for (const event of events) {
    for (const file of event.files) {
      const key = ctx.fileKey(file.relpath)
      let entry = fileMap.get(key)
      if (entry === undefined) {
        entry = { relpath: file.relpath, digests: new Set<string>() }
        fileMap.set(key, entry)
      }
      if (typeof file.digest === 'string' && file.digest !== '') entry.digests.add(file.digest)
    }
  }
  const files: EvidenceFile[] = []
  for (const entry of fileMap.values()) {
    if (entry.digests.size === 1) {
      files.push({ relpath: entry.relpath, digest: [...entry.digests][0] })
    } else {
      files.push({ relpath: entry.relpath })
      if (entry.digests.size > 1) addNote(`conflicting digests for "${entry.relpath}"; aggregate digest omitted`)
    }
  }

  return { events, files, notes, stats }
}
