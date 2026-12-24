/**
 * COG-1 dev mode — workspace and project identity resolution.
 *
 * Resolves a target path (or the session cwd) against the roots the host
 * authorized for one session, and derives the two local identity keys the
 * coding-mode data model stores:
 *
 * - `identityKey` (project `pid` lookup): the canonical local Git common
 *   directory for Git repositories, or the selected allowed root for
 *   non-Git scopes. Linked worktrees share the common directory, so they
 *   share the project identity; independent clones and copies keep separate
 *   common directories and stay isolated; nested repositories bind to the
 *   nearest repository.
 * - `rootKey` (workspace `wid` lookup): the canonical worktree top-level for
 *   Git repositories, or the selected allowed root for non-Git scopes.
 *   Different worktrees of the same project therefore get different `wid`s.
 *
 * `identityKey` / `rootKey` are comparison keys, not display paths: separators
 * are normalized and Windows folds case. `root` / `topLevel` carry the
 * canonical path with real filesystem case. On non-Windows platforms paths
 * compare case-sensitively; the design asks for file-system rules rather than
 * forcing lowercase everywhere.
 *
 * Design: `docs/06-研发模式V1/CODING-MODE-V1.md` §2. The host APIs used by
 * `resolveSessionWorkspace` are documented in `CODING-PROBES-V1.md` §5.2;
 * they were verified against host source there but have not been exercised in
 * a running plugin turn. Every host call is therefore defensive and falls
 * back to the session cwd, and `resolveSessionWorkspace` never throws.
 *
 * Path rules:
 * - Existing paths are canonicalized with the OS real path. A path that does
 *   not exist yet resolves its nearest existing ancestor and appends the
 *   remaining segments; `..`/`.` inside the existing prefix are resolved
 *   physically where possible.
 * - Containment is segment-aware: `/a/sub2` is not inside `/a/sub`.
 * - Symlinks/junctions clearing the allowed roots are rejected before any
 *   Git probe runs.
 * - The Git probe runs the exact argument array
 *   `git --no-optional-locks -C <dir> rev-parse --path-format=absolute
 *   --show-toplevel --git-common-dir` via `execFile` with `shell: false`.
 */

import { execFile } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, parse, resolve } from 'node:path'

const IS_WINDOWS = process.platform === 'win32'
const PATH_SEP = IS_WINDOWS ? '\\' : '/'
const GIT_TIMEOUT_MS = 5_000
const GIT_MAX_BUFFER_BYTES = 1024 * 1024

/**
 * Git environment variables that could redirect `-C` to another repository or
 * stop discovery at a configured ceiling. The probe must answer for the
 * nearest repository at `dir`, not for whatever the host environment says.
 */
const GIT_LOCATION_ENV_KEYS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
])

/** Stable error codes thrown by `resolveScope` and returned in failures. */
export const SCOPE_ERROR_CODES = {
  invalidCwd: 'SCOPE_INVALID_CWD',
  invalidAllowedRoots: 'SCOPE_INVALID_ALLOWED_ROOTS',
  invalidTarget: 'SCOPE_INVALID_TARGET',
  invalidGitOption: 'SCOPE_INVALID_GIT_OPTION',
  targetOutsideAllowedRoots: 'SCOPE_TARGET_OUTSIDE_ALLOWED_ROOTS',
  noWorkingDirectory: 'SCOPE_NO_WORKING_DIRECTORY',
} as const

export type ScopeKind = 'git' | 'dir'

/** Result of resolving one target path to a project/workspace scope. */
export interface ScopeResult {
  /** `'git'` when the nearest repository contributes identity; otherwise `'dir'`. */
  kind: ScopeKind
  /**
   * Project identity key. Git: canonical common Git directory (shared by all
   * linked worktrees of one local repository). Non-Git: canonical selected
   * allowed root. Use together with `kind` as the project registry key.
   */
  identityKey: string
  /**
   * Workspace identity key. Git: canonical worktree top-level. Non-Git:
   * canonical selected allowed root. Use with `identityKey` for the workspace
   * registry key.
   */
  rootKey: string
  /** Canonical scope root: Git top-level for `'git'`, selected allowed root for `'dir'`. */
  root: string
  /** Canonical Git worktree top-level; present only when `kind === 'git'` (equals `root`). */
  topLevel?: string
}

/** Successful Git probe result. Paths may be relative; they are canonicalized by the caller. */
export interface GitProbeSuccess {
  ok: true
  topLevel: string
  commonDir: string
}

/** Failed / unavailable Git probe result. */
export interface GitProbeFailure {
  ok: false
  reason?: string
}

export type GitProbeResult = GitProbeSuccess | GitProbeFailure

/**
 * Custom Git probe, mainly for tests and alternate discovery. Returning
 * `null`/`undefined`, `{ok:false}`, or throwing means "no repository".
 */
export type GitProbe = (
  dir: string,
) => GitProbeResult | null | undefined | Promise<GitProbeResult | null | undefined>

export interface ScopeInput {
  /** Session working directory (relative paths resolve against `process.cwd()`). */
  cwd: string
  /** Host-authorized roots; relative entries resolve against the canonical `cwd`. */
  allowedRoots: readonly string[]
  /** Target path. Relative resolves against `cwd`; omitted/empty means `cwd` itself. */
  target?: string
  /**
   * Git detection override:
   * - `undefined` / `true`: run the system `git` executable;
   * - `false`: skip Git detection and resolve as `kind: 'dir'`;
   * - `string`: run that executable instead of `git`;
   * - `GitProbe`: inject a probe (tests / alternate discovery).
   */
  git?: boolean | string | GitProbe
}

/** Result of `resolveSessionWorkspace`: never throws, reports degradation in `warnings`. */
export interface SessionWorkspaceSuccess {
  ok: true
  scope: ScopeResult
  /** Canonical effective working directory used to resolve relative paths. */
  cwd: string
  /** Canonical, deduplicated roots actually used for scope resolution. */
  allowedRoots: string[]
  /** Canonical target the scope was resolved for. */
  target: string
  /** Host API failures / fallbacks. Empty when every host source answered. */
  warnings: string[]
}

export interface SessionWorkspaceFailure {
  ok: false
  error: string
  /** Error code (for target-outside-root this is `SCOPE_TARGET_OUTSIDE_ALLOWED_ROOTS`). */
  code?: string
  /** Best-effort canonical cwd, or `null` when unavailable. */
  cwd: string | null
  /** Best-effort canonical allowed roots. */
  allowedRoots: string[]
  /** Target as supplied, or as far as it could be canonicalized. */
  target: string
  warnings: string[]
}

export type SessionWorkspaceResult = SessionWorkspaceSuccess | SessionWorkspaceFailure

interface ScopeError extends Error {
  code: string
}

function scopeError(code: string, message: string): ScopeError {
  const error = new Error(message) as ScopeError
  error.name = 'ScopeError'
  error.code = code
  return error
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function errorCodeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

function pathValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.trim() === '' ? undefined : value
}

// ---------------------------------------------------------------------------
// Path normalization and comparison
// ---------------------------------------------------------------------------

/** Split an absolute path into its root (`C:\`, `\\server\share\`, `/`) and raw segments. */
function splitAbsolute(absPath: string): { root: string; parts: string[] } {
  const normalized = IS_WINDOWS ? absPath.replace(/\//g, '\\') : absPath
  const { root } = parse(normalized)
  const rest = normalized.slice(root.length)
  return {
    root,
    parts: rest.split(IS_WINDOWS ? /\\+/ : /\/+/).filter(part => part.length > 0),
  }
}

/**
 * Canonicalize an already absolute path: real path when it exists, otherwise
 * the real path of the nearest existing ancestor plus the remaining segments.
 * Never throws for ordinary paths; falls back to a lexical resolve if even the
 * root cannot be resolved.
 */
function canonicalizeAbsolute(absPath: string): string {
  try {
    return realpathSync.native(absPath)
  } catch {
    // Not an existing path; walk up to the nearest existing ancestor.
  }
  const { root, parts } = splitAbsolute(absPath)
  const remainder: string[] = []
  let count = parts.length
  while (count > 0) {
    const prefix = root + parts.slice(0, count).join(PATH_SEP)
    try {
      const real = realpathSync.native(prefix)
      return remainder.length === 0 ? real : resolve(real, ...remainder)
    } catch {
      count -= 1
      remainder.unshift(parts[count] ?? '')
    }
  }
  try {
    const realRoot = realpathSync.native(root)
    return remainder.length === 0 ? realRoot : resolve(realRoot, ...remainder)
  } catch {
    return resolve(root, ...remainder)
  }
}

/**
 * Resolve a (possibly relative, possibly nonexistent, possibly symlinked)
 * path to its canonical absolute form. Symlinks in the existing prefix are
 * resolved with the OS real path; nonexistent trailing segments are appended
 * after the nearest existing ancestor.
 * @param input - path to canonicalize.
 * @param base - base directory for relative input; defaults to `process.cwd()`.
 * @returns canonical absolute path.
 */
export function canonicalizePath(input: string, base?: string): string {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new TypeError('scope: path must be a non-empty string')
  }
  if (isAbsolute(input)) {
    // Windows root-relative paths (`\foo`) need the current drive attached.
    if (IS_WINDOWS && /^[\\/](?![\\/])/.test(input)) return canonicalizeAbsolute(resolve(input))
    return canonicalizeAbsolute(input)
  }
  const baseDir = base !== undefined && base !== '' ? canonicalizePath(base) : process.cwd()
  const trimmedBase = baseDir.replace(/[\\/]+$/, '')
  const relative = IS_WINDOWS ? input.replace(/\//g, '\\') : input
  return canonicalizeAbsolute(`${trimmedBase}${PATH_SEP}${relative}`)
}

/**
 * Normalize a canonical/absolute path into the key used for identity and
 * containment comparison: forward separators become platform separators,
 * trailing separators are dropped (except at a filesystem root), and Windows
 * keys are lowercased. Other platforms keep case.
 * @param path - absolute path (canonical preferred).
 * @returns comparison key.
 */
export function pathComparisonKey(path: string): string {
  if (typeof path !== 'string' || path === '') throw new TypeError('scope: path must be a non-empty string')
  let key = IS_WINDOWS ? path.replace(/\//g, '\\').toLowerCase() : path
  const { root } = parse(key)
  if (key !== root) key = key.replace(/[\\/]+$/, '')
  return key
}

function keyWithin(candidateKey: string, rootKey: string): boolean {
  if (candidateKey === rootKey) return true
  const prefix = rootKey.endsWith(PATH_SEP) ? rootKey : rootKey + PATH_SEP
  return candidateKey.startsWith(prefix)
}

/**
 * Segment-aware containment test on canonical/absolute paths. Uses the same
 * comparison key rules as `pathComparisonKey` (case-insensitive on Windows,
 * case-sensitive elsewhere).
 * @param candidate - path to test.
 * @param root - allowed root.
 * @returns true when `candidate` equals `root` or is a descendant of it.
 */
export function isPathWithin(candidate: string, root: string): boolean {
  return keyWithin(pathComparisonKey(candidate), pathComparisonKey(root))
}

// ---------------------------------------------------------------------------
// Input validation and preparation
// ---------------------------------------------------------------------------

interface AllowedRoot {
  /** Canonical display path. */
  root: string
  /** Comparison key. */
  key: string
}

interface PreparedScope {
  cwd: string
  allowedRoots: AllowedRoot[]
  target: string
  targetKey: string
}

function validateGitOption(git: ScopeInput['git']): void {
  if (git === undefined || git === null || typeof git === 'boolean' || typeof git === 'string' || typeof git === 'function') return
  throw scopeError(
    SCOPE_ERROR_CODES.invalidGitOption,
    'scope: git must be a boolean, an executable path string, or a probe function',
  )
}

function prepareScope(input: ScopeInput): PreparedScope {
  if (input === null || typeof input !== 'object') {
    throw scopeError(SCOPE_ERROR_CODES.invalidCwd, 'scope: input must be an object with cwd and allowedRoots')
  }
  const cwdRaw = input.cwd
  if (typeof cwdRaw !== 'string' || cwdRaw.trim() === '') {
    throw scopeError(SCOPE_ERROR_CODES.invalidCwd, 'scope: cwd must be a non-empty string')
  }
  if (!Array.isArray(input.allowedRoots)) {
    throw scopeError(SCOPE_ERROR_CODES.invalidAllowedRoots, 'scope: allowedRoots must be a non-empty array of directory paths')
  }
  validateGitOption(input.git)

  const cwd = canonicalizePath(cwdRaw)

  const allowedRoots: AllowedRoot[] = []
  const seenRootKeys = new Set<string>()
  for (const entry of input.allowedRoots) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw scopeError(SCOPE_ERROR_CODES.invalidAllowedRoots, 'scope: allowedRoots entries must be non-empty strings')
    }
    const root = canonicalizePath(entry, cwd)
    const key = pathComparisonKey(root)
    if (seenRootKeys.has(key)) continue
    seenRootKeys.add(key)
    allowedRoots.push({ root, key })
  }
  if (allowedRoots.length === 0) {
    throw scopeError(SCOPE_ERROR_CODES.invalidAllowedRoots, 'scope: allowedRoots must contain at least one directory root')
  }

  const targetInput = input.target
  if (targetInput !== undefined && targetInput !== null && typeof targetInput !== 'string') {
    throw scopeError(SCOPE_ERROR_CODES.invalidTarget, 'scope: target must be a string when provided')
  }
  const targetRaw = typeof targetInput === 'string' && targetInput.trim() !== '' ? targetInput : cwdRaw
  const target = targetRaw === cwd ? cwd : canonicalizePath(targetRaw, cwd)
  const targetKey = pathComparisonKey(target)

  if (!allowedRoots.some(root => keyWithin(targetKey, root.key))) {
    throw scopeError(
      SCOPE_ERROR_CODES.targetOutsideAllowedRoots,
      `scope: target "${targetRaw}" resolves to "${target}", outside allowed roots: ${allowedRoots.map(root => `"${root.root}"`).join(', ')}`,
    )
  }

  return { cwd, allowedRoots, target, targetKey }
}

/** Nearest existing directory at or above `path` (a file's parent counts). */
function existingDirectoryAt(path: string): string {
  let current = path
  for (;;) {
    try {
      if (statSync(current).isDirectory()) return current
    } catch {
      // Keep walking up.
    }
    const parent = dirname(current)
    if (parent === current) return current
    current = parent
  }
}

// ---------------------------------------------------------------------------
// Git probe
// ---------------------------------------------------------------------------

function gitProbeEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (GIT_LOCATION_ENV_KEYS.has(key.toUpperCase())) continue
    env[key] = value
  }
  env.GIT_TERMINAL_PROMPT = '0'
  return env
}

/**
 * Run the exact `git rev-parse` probe from CODING-MODE-V1 §2 via `execFile`
 * (argument array, no shell). Failures, timeouts and unexpected output all
 * resolve to `{ok:false}` so callers fall back conservatively.
 */
function probeGitWithExecutable(dir: string, executable: string): Promise<GitProbeResult> {
  return new Promise((resolvePromise) => {
    let settled = false
    const finish = (result: GitProbeResult): void => {
      if (settled) return
      settled = true
      resolvePromise(result)
    }
    const args = [
      '--no-optional-locks',
      '-C',
      dir,
      'rev-parse',
      '--path-format=absolute',
      '--show-toplevel',
      '--git-common-dir',
    ]
    try {
      execFile(
        executable,
        args,
        {
          env: gitProbeEnv(),
          windowsHide: true,
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER_BYTES,
          encoding: 'utf8',
          shell: false,
        },
        (error, stdout, stderr) => {
          if (error !== null) {
            const detail = String(stderr ?? '').trim() || error.message || 'git failed'
            finish({ ok: false, reason: detail })
            return
          }
          const lines = String(stdout ?? '').split(/\r?\n/).filter(line => line.length > 0)
          const topLevel = lines[0]
          const commonDir = lines[1]
          if (topLevel === undefined || commonDir === undefined) {
            finish({ ok: false, reason: 'unexpected git rev-parse output' })
            return
          }
          finish({ ok: true, topLevel, commonDir })
        },
      )
    } catch (error) {
      finish({ ok: false, reason: errorText(error) })
    }
  })
}

async function runGitProbe(dir: string, git: ScopeInput['git']): Promise<GitProbeResult> {
  if (git === false) return { ok: false, reason: 'git probing disabled' }
  if (typeof git === 'function') {
    try {
      const result = await git(dir)
      if (result === null || result === undefined || typeof result !== 'object') {
        return { ok: false, reason: 'git probe found no repository' }
      }
      const record = result as { ok?: unknown; topLevel?: unknown; commonDir?: unknown; reason?: unknown }
      const topLevel = typeof record.topLevel === 'string' ? record.topLevel : ''
      const commonDir = typeof record.commonDir === 'string' ? record.commonDir : ''
      if (record.ok !== false && topLevel !== '' && commonDir !== '') {
        return { ok: true, topLevel, commonDir }
      }
      return {
        ok: false,
        reason: typeof record.reason === 'string' ? record.reason : 'git probe found no repository',
      }
    } catch (error) {
      return { ok: false, reason: errorText(error) }
    }
  }
  const executable = typeof git === 'string' && git.trim() !== '' ? git : 'git'
  return probeGitWithExecutable(dir, executable)
}

interface CanonicalGitIdentity {
  topLevel: string
  commonDir: string
}

/**
 * Canonicalize probe output and reject identities whose directories do not
 * exist. A stale or malformed Git answer must not mint a project identity.
 */
function canonicalGitIdentity(result: GitProbeSuccess, probeDir: string): CanonicalGitIdentity | undefined {
  try {
    const topLevel = canonicalizePath(result.topLevel, probeDir)
    if (!statSync(topLevel).isDirectory()) return undefined
    const commonDir = canonicalizePath(result.commonDir, probeDir)
    if (!statSync(commonDir).isDirectory()) return undefined
    return { topLevel, commonDir }
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Scope resolution
// ---------------------------------------------------------------------------

function selectLongestRoot(targetKey: string, roots: readonly AllowedRoot[]): AllowedRoot | undefined {
  let best: AllowedRoot | undefined
  for (const root of roots) {
    if (!keyWithin(targetKey, root.key)) continue
    if (best === undefined || root.key.length > best.key.length) best = root
  }
  return best
}

async function buildScope(prepared: PreparedScope, git: ScopeInput['git']): Promise<ScopeResult> {
  const probeDir = existingDirectoryAt(prepared.target)
  const probe = await runGitProbe(probeDir, git)
  if (probe.ok) {
    const identity = canonicalGitIdentity(probe, probeDir)
    if (identity !== undefined) {
      const topLevelKey = pathComparisonKey(identity.topLevel)
      const topAllowed = prepared.allowedRoots.some(root => keyWithin(topLevelKey, root.key))
      if (topAllowed) {
        return {
          kind: 'git',
          identityKey: pathComparisonKey(identity.commonDir),
          rootKey: topLevelKey,
          root: identity.topLevel,
          topLevel: identity.topLevel,
        }
      }
      // The repository top-level is outside the authorized roots. Do not let
      // Git widen the scope: fall through to an isolated directory scope.
    }
  }
  const chosen = selectLongestRoot(prepared.targetKey, prepared.allowedRoots)
  if (chosen === undefined) {
    // prepareScope already rejected this; keep a defensive guard.
    throw scopeError(
      SCOPE_ERROR_CODES.targetOutsideAllowedRoots,
      `scope: target "${prepared.target}" is outside the allowed roots`,
    )
  }
  return {
    kind: 'dir',
    identityKey: chosen.key,
    rootKey: chosen.key,
    root: chosen.root,
  }
}

interface DetailedScope {
  scope: ScopeResult
  cwd: string
  allowedRoots: string[]
  target: string
}

async function resolveScopeDetailed(input: ScopeInput): Promise<DetailedScope> {
  const prepared = prepareScope(input)
  const scope = await buildScope(prepared, input.git)
  return {
    scope,
    cwd: prepared.cwd,
    allowedRoots: prepared.allowedRoots.map(root => root.root),
    target: prepared.target,
  }
}

/**
 * Resolve one target path to its project/workspace scope.
 *
 * Git success + top-level inside the allowed roots → `kind: 'git'`:
 * `identityKey` is the canonical common Git directory, `rootKey` / `root` /
 * `topLevel` are the canonical worktree top-level. No Git, a failed probe, or
 * a top-level outside the allowed roots → `kind: 'dir'`: `rootKey` is the
 * longest allowed root containing the target, and `identityKey === rootKey`.
 *
 * @param input - cwd, authorized roots, optional target, optional Git override.
 * @returns the resolved scope.
 * @throws ScopeError (`SCOPE_TARGET_OUTSIDE_ALLOWED_ROOTS`) when the resolved
 *   target is outside every allowed root, or for invalid input.
 */
export async function resolveScope(input: ScopeInput): Promise<ScopeResult> {
  const detailed = await resolveScopeDetailed(input)
  return detailed.scope
}

// ---------------------------------------------------------------------------
// Session workspace collection (host APIs, all defensive)
// ---------------------------------------------------------------------------

/** Resolve a Cordis service by direct property first, then `ctx.get(name)`. */
function serviceOf(ctx: unknown, name: string): unknown {
  try {
    const direct = (ctx as Record<string, unknown> | null | undefined)?.[name]
    if (direct !== undefined && direct !== null) return direct
  } catch {
    // Fall through to ctx.get.
  }
  try {
    const getter = (ctx as { get?: (service: string) => unknown } | null | undefined)?.get
    if (typeof getter === 'function') {
      const viaGet = getter.call(ctx, name)
      if (viaGet !== undefined && viaGet !== null) return viaGet
    }
  } catch {
    // Service lookup failed; caller records the fallback.
  }
  return undefined
}

function bestEffortCanonicalRoots(roots: readonly string[], cwd: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    try {
      const canonical = canonicalizePath(root, cwd)
      const key = pathComparisonKey(canonical)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(canonical)
    } catch {
      // Skip uncanonicalizable entries in failure details.
    }
  }
  return out
}

async function resolveSessionWorkspaceInner(
  ctx: unknown,
  agent: unknown,
  target?: string,
): Promise<SessionWorkspaceResult> {
  const warnings: string[] = []
  const rootCandidates: string[] = []

  const addRoot = (value: unknown): string | undefined => {
    const path = pathValue(value)
    if (path === undefined) return undefined
    if (!rootCandidates.includes(path)) rootCandidates.push(path)
    return path
  }

  // 1. agent.session.header.cwd (original project directory, immutable).
  let session: unknown
  let headerCwd: string | undefined
  try {
    session = (agent as { session?: unknown } | null | undefined)?.session
    if (session === undefined || session === null) {
      warnings.push('agent.session unavailable; using other session roots')
    } else {
      headerCwd = addRoot((session as { header?: { cwd?: unknown } }).header?.cwd)
      if (headerCwd === undefined) warnings.push('agent.session.header.cwd unavailable; using other session roots')
    }
  } catch (error) {
    warnings.push(`agent.session unavailable: ${errorText(error)}`)
  }

  // 2. ctx.workingDirectory.get(agent.session): effective current directory.
  let workingDir: string | undefined
  try {
    const service = serviceOf(ctx, 'workingDirectory') as { get?: (value: unknown) => unknown } | undefined
    if (service === undefined) {
      warnings.push('ctx.workingDirectory unavailable; using session cwd fallback')
    } else if (typeof service.get !== 'function') {
      warnings.push('ctx.workingDirectory.get unavailable; using session cwd fallback')
    } else if (session === undefined || session === null) {
      warnings.push('ctx.workingDirectory.get skipped: agent.session unavailable')
    } else {
      const value = await service.get(session)
      workingDir = addRoot(value)
      if (workingDir === undefined) warnings.push('ctx.workingDirectory.get returned no directory; using session cwd fallback')
    }
  } catch (error) {
    warnings.push(`ctx.workingDirectory.get failed: ${errorText(error)}; using session cwd fallback`)
  }

  // 3. ctx.sandboxPolicy.resolve({session}): workspaceRoot + additionalWritableRoots.
  let workspaceRoot: string | undefined
  const additionalRoots: string[] = []
  try {
    const service = serviceOf(ctx, 'sandboxPolicy') as { resolve?: (input: { session: unknown }) => unknown } | undefined
    if (service === undefined) {
      warnings.push('ctx.sandboxPolicy unavailable; using session cwd fallback')
    } else if (typeof service.resolve !== 'function') {
      warnings.push('ctx.sandboxPolicy.resolve unavailable; using session cwd fallback')
    } else if (session === undefined || session === null) {
      warnings.push('ctx.sandboxPolicy.resolve skipped: agent.session unavailable')
    } else {
      const policy = (await service.resolve({ session })) as
        | { workspaceRoot?: unknown; additionalWritableRoots?: unknown }
        | null
        | undefined
      workspaceRoot = addRoot(policy?.workspaceRoot)
      const rawAdditional = policy?.additionalWritableRoots
      if (Array.isArray(rawAdditional)) {
        let invalid = 0
        for (const entry of rawAdditional) {
          const path = addRoot(entry)
          if (path === undefined) {
            invalid += 1
            continue
          }
          additionalRoots.push(path)
        }
        if (invalid > 0) {
          warnings.push(`ctx.sandboxPolicy.resolve returned ${invalid} invalid additionalWritableRoots entries; ignored`)
        }
      } else if (rawAdditional !== undefined && rawAdditional !== null) {
        warnings.push('ctx.sandboxPolicy.resolve returned non-array additionalWritableRoots; ignored')
      }
      if (workspaceRoot === undefined && additionalRoots.length === 0) {
        warnings.push('ctx.sandboxPolicy.resolve returned no workspace root; using session cwd fallback')
      }
    }
  } catch (error) {
    warnings.push(`ctx.sandboxPolicy.resolve failed: ${errorText(error)}; using session cwd fallback`)
  }

  // Effective cwd: current working directory first, then original project,
  // then sandbox roots, then process cwd as the conservative last resort.
  const hostCwd = workingDir ?? headerCwd ?? workspaceRoot ?? additionalRoots[0]
  let effectiveCwd = hostCwd
  if (effectiveCwd === undefined) {
    try {
      effectiveCwd = pathValue(process.cwd())
    } catch (error) {
      warnings.push(`process.cwd unavailable: ${errorText(error)}`)
    }
  }
  if (effectiveCwd === undefined) {
    try {
      effectiveCwd = pathValue(homedir())
    } catch (error) {
      warnings.push(`os.homedir unavailable: ${errorText(error)}`)
    }
  }
  if (effectiveCwd === undefined) {
    return {
      ok: false,
      error: 'scope: no working directory available from host session or process; refusing to guess an allowed root',
      code: SCOPE_ERROR_CODES.noWorkingDirectory,
      cwd: null,
      allowedRoots: [],
      target: typeof target === 'string' ? target : '',
      warnings,
    }
  }
  if (hostCwd === undefined) warnings.push('no session root from host APIs; using process cwd fallback')

  const allowedRoots = rootCandidates.length > 0 ? rootCandidates : [effectiveCwd]
  const targetInput = target as string | undefined

  try {
    const detailed = await resolveScopeDetailed({ cwd: effectiveCwd, allowedRoots, target: targetInput })
    return {
      ok: true,
      scope: detailed.scope,
      cwd: detailed.cwd,
      allowedRoots: detailed.allowedRoots,
      target: detailed.target,
      warnings,
    }
  } catch (error) {
    let cwdOut: string | null = null
    try {
      cwdOut = canonicalizePath(effectiveCwd)
    } catch {
      cwdOut = null
    }
    const allowedOut = bestEffortCanonicalRoots(allowedRoots, cwdOut ?? effectiveCwd)
    let targetOut: string
    if (typeof targetInput === 'string' && targetInput.trim() !== '') {
      try {
        targetOut = canonicalizePath(targetInput, cwdOut ?? effectiveCwd)
      } catch {
        targetOut = targetInput
      }
    } else {
      targetOut = cwdOut ?? effectiveCwd
    }
    const code = errorCodeOf(error)
    return {
      ok: false,
      error: errorText(error),
      ...(code === undefined ? {} : { code }),
      cwd: cwdOut,
      allowedRoots: allowedOut,
      target: targetOut,
      warnings,
    }
  }
}

/**
 * Collect the session's authorized roots from the host and resolve a scope.
 *
 * Host sources (CODING-PROBES-V1 §5.2; runtime behavior still unverified):
 * - `agent.session.header.cwd` — original project directory;
 * - `ctx.workingDirectory.get(agent.session)` — effective current directory;
 * - `ctx.sandboxPolicy.resolve({ session: agent.session })` — `workspaceRoot`
 *   and `additionalWritableRoots`.
 *
 * All returned roots are authorized for this session; the effective working
 * directory is `workingDirectory` → `header.cwd` → `workspaceRoot` → first
 * additional root → `process.cwd()`. Every host call is wrapped: a missing,
 * throwing, or malformed source degrades to the next source and records a
 * warning. This function never throws to the turn; a target outside the
 * collected roots is returned as `{ok:false, code:'SCOPE_TARGET_OUTSIDE_ALLOWED_ROOTS'}`.
 *
 * @param ctx - plugin context exposing `workingDirectory` / `sandboxPolicy`.
 * @param agent - live agent whose `session` identifies the turn.
 * @param target - optional target path (relative to effective cwd; default cwd).
 * @returns resolved scope plus the cwd/roots actually used, or a structured failure.
 */
export async function resolveSessionWorkspace(
  ctx: unknown,
  agent: unknown,
  target?: string,
): Promise<SessionWorkspaceResult> {
  try {
    return await resolveSessionWorkspaceInner(ctx, agent, target)
  } catch (error) {
    const code = errorCodeOf(error)
    return {
      ok: false,
      error: errorText(error),
      ...(code === undefined ? {} : { code }),
      cwd: null,
      allowedRoots: [],
      target: typeof target === 'string' ? target : '',
      warnings: [`unexpected scope failure: ${errorText(error)}`],
    }
  }
}
