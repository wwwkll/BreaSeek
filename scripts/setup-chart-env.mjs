#!/usr/bin/env node
/**
 * Prepare the optional Python chart renderer.
 *
 * DSH installs the Node plugin; it cannot install Python or Graphviz itself.
 * This script creates an isolated virtual environment at
 * `~/.breaseek/chart-python` (or `$BREASEEK_HOME/chart-python`) and installs
 * `tools/requirements-charts.txt` there. It never modifies the system Python
 * environment, and it skips the download when the imports already work.
 *
 * Run explicitly with `npm run setup`. The package `postinstall` hook also
 * calls it with `--postinstall`; a failure there is reported but does not abort
 * the plugin installation, because charting is optional and Graphviz may need
 * a separate system install.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const requirements = join(root, 'tools', 'requirements-charts.txt')
const home = resolve(process.env.BREASEEK_HOME || join(homedir(), '.breaseek'))
const venv = join(home, 'chart-python')
const windows = process.platform === 'win32'
const venvPython = windows
  ? join(venv, 'Scripts', 'python.exe')
  : join(venv, 'bin', 'python')
const postinstall = process.argv.includes('--postinstall')
  || process.env.npm_lifecycle_event === 'postinstall'

function fail(message) {
  if (postinstall) {
    console.warn(`[BreaSeek setup] ${message}`)
    console.warn('[BreaSeek setup] 插件已安装；图表依赖未就绪。稍后运行 `npm run setup` 重试。')
    process.exitCode = 0
    return
  }
  console.error(`[BreaSeek setup] ${message}`)
  process.exitCode = 1
}

function run(command, args, capture = false) {
  return spawnSync(command, args, {
    cwd: root,
    stdio: capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      PYTHONDONTWRITEBYTECODE: '1',
    },
  })
}

function candidates() {
  if (process.env.BREASEEK_PYTHON) {
    return [{ command: process.env.BREASEEK_PYTHON, args: [] }]
  }
  if (windows) {
    return [
      { command: 'py', args: ['-3'] },
      { command: 'python', args: [] },
      { command: 'python3', args: [] },
    ]
  }
  return [
    { command: 'python3', args: [] },
    { command: 'python', args: [] },
  ]
}

function findPython() {
  for (const candidate of candidates()) {
    const result = run(candidate.command, [...candidate.args, '--version'], true)
    if (result.status === 0) return candidate
  }
  return undefined
}

function importsWork(command, prefix = []) {
  const result = run(command, [...prefix, '-c', 'import numpy, matplotlib, scipy, sklearn, cartopy, geopandas'], true)
  return result.status === 0
}

function graphvizStatus() {
  const configured = process.env.BREASEEK_DOT
  if (configured && existsSync(configured)) return configured
  const fromPath = run('dot', ['-V'], true)
  if (fromPath.status === 0) return 'dot (PATH)'
  const local = join(process.env.LOCALAPPDATA || '', 'BreaSeek', 'graphviz', 'bin', 'dot.exe')
  if (existsSync(local)) return local
  const checkout = join(root, '..', '_logs', 'gv', 'graphviz', 'bin', 'dot.exe')
  if (existsSync(checkout)) return checkout
  return ''
}

function install(python) {
  if (!existsSync(venvPython)) {
    console.log(`[BreaSeek setup] 创建图表环境：${venv}`)
    const created = run(python, ['-m', 'venv', venv])
    if (created.status !== 0) {
      return fail('无法创建 Python 虚拟环境。请安装 Python 3.10+ 后重试。')
    }
  }
  console.log('[BreaSeek setup] 安装图表依赖（首次可能较慢）…')
  const upgraded = run(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'])
  if (upgraded.status !== 0) {
    return fail('pip 升级失败；请检查网络或代理后重试。')
  }
  const installed = run(venvPython, ['-m', 'pip', 'install', '-r', requirements])
  if (installed.status !== 0) {
    return fail('图表依赖安装失败；请检查 Python、网络和编译工具后重试。')
  }
  if (!importsWork(venvPython)) {
    return fail('图表依赖安装完成，但导入检查仍未通过。')
  }
}

console.log(`[BreaSeek setup] 数据目录：${home}`)
const systemPython = findPython()
const venvReady = existsSync(venvPython) && importsWork(venvPython)
const systemReady = systemPython !== undefined && importsWork(systemPython.command, systemPython.args)

if (venvReady) {
  console.log('[BreaSeek setup] Python 图表依赖已就绪。')
} else if (systemReady) {
  console.log('[BreaSeek setup] 系统 Python 已具备图表依赖，跳过虚拟环境安装。')
} else {
  if (!systemPython) {
    fail('未找到 Python。请安装 Python 3.10+，然后运行 `npm run setup`。')
    process.exit()
  }
  install(systemPython)
}

const dot = graphvizStatus()
if (dot) {
  console.log(`[BreaSeek setup] Graphviz：${dot}`)
} else {
  console.warn('[BreaSeek setup] 未找到 Graphviz（dot）。纯 Python 图表可用，flow/decision 等图型需要它：')
  console.warn('  Windows: winget install Graphviz.Graphviz')
  console.warn('  macOS:   brew install graphviz')
  console.warn('  Ubuntu:  sudo apt install graphviz')
  console.warn('  或设置 BREASEEK_DOT 指向 dot 可执行文件。')
}

console.log('[BreaSeek setup] 完成。')
