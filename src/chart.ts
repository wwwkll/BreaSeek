/** Structured chart tool and a lazy, serial stdio Python worker. No web server. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { dirname, basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { figureMarkdown } from './figure.ts'
import { DRAWING_GUIDE } from './visual.ts'
import { VisualDraftStore, guideSeen, gateable, lastPublishedChart, recordPublished } from './visual-draft.ts'
import { CHART_USAGE, CATALOG_RULES, GRAPH_COMMON, MAP_COMMON, XY_TABLE, GRAPH_TABLE, familyOf, familyTable } from './chart-usage.ts'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
export const CHART_TYPES = [
  'bar', 'barh', 'grouped_bar', 'stacked_bar', 'line', 'area', 'scatter', 'bubble',
  'fit', 'density', 'violin', 'box', 'forest', 'heatmap', 'state_bands',
  'small_multiples', 'waterfall', 'quadrant', 'marginal', 'inset', 'pie', 'donut',
  'map_points', 'map_density', 'choropleth', 'flow', 'decision', 'architecture',
  'state_machine', 'dependency', 'tree', 'mindmap', 'sequence', 'gantt',
] as const
const numbers = { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: 10000 }
const strings = { type: 'array', items: { type: 'string', maxLength: 200 }, minItems: 1, maxItems: 100 }
const matrix = { type: 'array', items: numbers, minItems: 1, maxItems: 100 }
const object = (properties: any, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false })
const str = { type: 'string', maxLength: 200 }
const num = { type: 'number' }
const list = (items: any, maxItems = 100) => ({ type: 'array', items, minItems: 1, maxItems })

/** Data contracts are also used by the worker's pre-render validation. */
export const CHART_DATA_SCHEMAS: Record<string, any> = {}
for (const type of CHART_TYPES) {
  let props: any = { x: numbers, y: numbers }; let required = ['x', 'y']
  if (['bar', 'barh', 'waterfall', 'pie', 'donut'].includes(type)) {
    props = { labels: strings, values: numbers }; required = ['labels', 'values']
  } else if (['grouped_bar', 'stacked_bar'].includes(type)) {
    props = { labels: strings, series: list(object({ label: str, values: numbers }, ['label', 'values']), 6) }; required = ['labels', 'series']
  } else if (['violin', 'box'].includes(type)) {
    props = { labels: strings, groups: matrix }; required = ['labels', 'groups']
  } else if (type === 'forest') {
    props = { labels: strings, estimate: numbers, lo: numbers, hi: numbers, reference: num }; required = ['labels', 'estimate', 'lo', 'hi']
  } else if (type === 'heatmap') {
    props = { matrix, labels: strings }; required = ['matrix', 'labels']
  } else if (type === 'bubble') {
    props = { x: numbers, y: numbers, size: numbers }; required = ['x', 'y', 'size']
  } else if (type === 'state_bands') {
    props = { x: numbers, y: numbers, states: strings }; required = ['x', 'y', 'states']
  } else if (type === 'small_multiples') {
    props = { panels: list(object({ title: str, x: numbers, y: numbers }, ['title', 'x', 'y']), 12), columns: { type: 'integer', minimum: 1, maximum: 4 } }; required = ['panels']
  } else if (type === 'quadrant') {
    props = { x: numbers, y: numbers, x_split: num, y_split: num, names: { ...strings, minItems: 4, maxItems: 4 } }; required = ['x', 'y', 'names']
  } else if (type === 'inset') {
    props = { x: numbers, y: numbers, xlim: { ...numbers, minItems: 2, maxItems: 2 }, ylim: { ...numbers, minItems: 2, maxItems: 2 } }; required = ['x', 'y', 'xlim', 'ylim']
  } else if (type.startsWith('map_')) {
    props = { lon: numbers, lat: numbers, values: numbers, extent: { ...numbers, minItems: 4, maxItems: 4 } }; required = ['lon', 'lat', 'values']
  } else if (type === 'choropleth') {
    props = { features: list(object({ name: str, value: num, coordinates: list({ ...numbers, minItems: 2, maxItems: 2 }, 1000) }, ['name', 'value', 'coordinates'])), extent: { ...numbers, minItems: 4, maxItems: 4 } }; required = ['features']
  } else if (type === 'mindmap') {
    props = {
      nodes: list(object({ id: str, label: str, kind: str, group: str }, ['id', 'label']), 60),
      edges: list(object({ from: str, to: str, label: str, dashed: { type: 'boolean' } }, ['from', 'to']), 120),
      direction: { type: 'string', enum: ['LR', 'radial'] },
    }; required = ['nodes', 'edges']
  } else if (['flow', 'decision', 'architecture', 'state_machine', 'dependency', 'tree'].includes(type)) {
    props = {
      nodes: list(object({ id: str, label: str, kind: { type: 'string', enum: ['process', 'decision', 'start', 'end'] }, group: str }, ['id', 'label']), 60),
      edges: list(object({ from: str, to: str, label: str, dashed: { type: 'boolean' } }, ['from', 'to']), 120),
      direction: { type: 'string', enum: ['LR', 'TB'] },
    }; required = ['nodes', 'edges']
  } else if (type === 'sequence') {
    props = {
      participants: strings,
      messages: list(object({ from: str, to: str, label: str, dashed: { type: 'boolean' } }, ['from', 'to', 'label']), 60),
      blocks: list(object({ label: str, start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 0 } }, ['label', 'start', 'end']), 10),
    }; required = ['participants', 'messages']
  } else if (type === 'gantt') {
    props = { tasks: list(object({ label: str, start: num, end: num }, ['label', 'start', 'end'])) }; required = ['tasks']
  }
  CHART_DATA_SCHEMAS[type] = object(props, required)
}

export const CHART_PARAMETERS = object({
  type: { type: 'string', enum: CHART_TYPES },
  data: { type: 'object', description: 'Data shape depends on type. Call draw_chart_guide with that type for the exact fields.' },
  lang: { type: 'string', enum: ['zh', 'en'], default: 'zh' },
  title: str, name: str, xlabel: str, ylabel: str, legend_title: str,
  footnote: { type: 'string', maxLength: 500 }, illustrative: { type: 'boolean' },
  reference: object({ kind: { type: 'string', enum: ['zero', 'hline', 'vline', 'diagonal'] }, value: num }, ['kind']),
}, ['type', 'data'])

function collectErrors(value: any, schema: any, path: string, errors: string[]): void {
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: expected ${schema.enum.join('/')}`)
    return
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${path}: expected object`)
      return
    }
    for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${path}.${key}: required`)
    for (const [key, v] of Object.entries(value)) {
      if (schema.additionalProperties === false && !schema.properties?.[key]) {
        errors.push(`${path}.${key}: unknown field`)
        continue
      }
      if (schema.properties?.[key]) collectErrors(v, schema.properties[key], `${path}.${key}`, errors)
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(`${path}: expected array`)
      return
    }
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) {
      errors.push(`${path}: invalid array length`)
    }
    value.forEach((v, i) => collectErrors(v, schema.items, `${path}[${i}]`, errors))
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value)) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) {
      errors.push(`${path}: invalid number`)
    }
  } else if (typeof value !== schema.type || (schema.maxLength && value.length > schema.maxLength)) {
    errors.push(`${path}: expected ${schema.type}`)
  }
}

/** Presentation fields models often put one level too deep. */
const PRESENTATION_KEYS = ['title', 'name', 'xlabel', 'ylabel', 'legend_title', 'footnote', 'illustrative']

/** Parse the year units the model naturally writes into gantt's numeric axis. */
function ganttYear(value: any): any {
  if (typeof value === 'number' || typeof value !== 'string') return value
  const text = value.trim()
  const quarter = /^(\d{4})-Q([1-4])$/i.exec(text)
  if (quarter) return Number(quarter[1]) + (Number(quarter[2]) - 1) / 4
  const month = /^(\d{4})[-/](\d{1,2})$/.exec(text)
  if (month) return Number(month[1]) + (Number(month[2]) - 1) / 12
  const year = /^(\d{4})$/.exec(text)
  return year ? Number(year[1]) : value
}

/**
 * Accept the common, unambiguous field placements models use without weakening
 * the chart contracts. Genuinely unknown fields still fail validation.
 */
export function normalizeChartInput(input: any): any {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  const chart = { ...input }
  if (!chart.data || typeof chart.data !== 'object' || Array.isArray(chart.data)) return chart
  const data = { ...chart.data }

  for (const key of PRESENTATION_KEYS) {
    if (data[key] !== undefined && chart[key] === undefined) chart[key] = data[key]
    delete data[key]
  }
  // These are layout/color hints the renderer does not accept; dropping them is
  // safer than rejecting an otherwise valid chart.
  delete data.color
  delete data.title_width

  if (['bar', 'barh', 'waterfall', 'pie', 'donut'].includes(chart.type)
    && data.values === undefined
    && Array.isArray(data.series)
    && data.series.length === 1
    && Array.isArray(data.series[0] && data.series[0].values)) {
    const series = data.series[0]
    data.values = series.values
    if (chart.legend_title === undefined) {
      if (typeof series.name === 'string') chart.legend_title = series.name
      else if (typeof series.label === 'string') chart.legend_title = series.label
    }
    delete data.series
  }

  if (chart.type === 'gantt' && Array.isArray(data.tasks)) {
    data.tasks = data.tasks.map((task: any) => {
      if (!task || typeof task !== 'object' || Array.isArray(task)) return task
      const next = { ...task }
      if (next.label === undefined && typeof next.name === 'string') next.label = next.name
      delete next.name
      delete next.category
      next.start = ganttYear(next.start)
      next.end = ganttYear(next.end)
      return next
    })
  }

  // A quadrant payload has a unique shape; infer the omitted type instead of
  // making the model reproduce an otherwise unnecessary field.
  if (chart.type === undefined && Array.isArray(data.names)
    && data.x_split !== undefined && data.y_split !== undefined) {
    chart.type = 'quadrant'
  }

  chart.data = data
  return chart
}

export function normalizeChart(input: any): any {
  if (Buffer.byteLength(JSON.stringify(input) ?? '') > 1_000_000) throw new Error('chart exceeds 1 MB')
  const normalized = normalizeChartInput(input)
  const errors: string[] = []
  collectErrors(normalized, CHART_PARAMETERS, 'chart', errors)
  const type = normalized && typeof normalized === 'object' && !Array.isArray(normalized) ? normalized.type : undefined
  const data = normalized && typeof normalized === 'object' && !Array.isArray(normalized) ? normalized.data : undefined
  // A missing or invalid type cannot select a data contract; report that once,
  // then validate the payload only when it is a real object and the type is known.
  if (typeof type === 'string' && CHART_DATA_SCHEMAS[type] && data !== null && typeof data === 'object' && !Array.isArray(data)) {
    collectErrors(data, CHART_DATA_SCHEMAS[type], 'data', errors)
  }
  if (errors.length > 0) {
    const shown = errors.slice(0, 12)
    const more = errors.length > shown.length ? `；另有 ${errors.length - shown.length} 处` : ''
    throw new Error(`参数有 ${errors.length} 处问题：${shown.join('；')}${more}`)
  }
  return { ...normalized, lang: normalized.lang ?? 'zh' }
}

/** Layer-2 selection description: what the tool is for, not how to build data. */
export const CHART_TOOL_DESCRIPTION = '用于生成可直接展示给用户的图表及结构化视觉内容。'
  + '当需要直观表达数据比较、变化趋势、分布、系统结构、因果关系、流程路径或决策过程时，主动考虑使用本工具。'
  + `支持的类型：${CHART_TYPES.join('、')}。`
  + '硬性流程：先调用 draw_chart_guide 并传 type，取得该图型的画面说明、适用场景与字段契约，再调用本工具；未取得说明的调用会被直接拒绝，不会渲染。不确定选哪种图型时，先调用 draw_chart_guide（不传 type）取得选择表与图型清单。'
  + '根据 type 构造 data。调用成功后工具直接把图返回给你，不会自动贴进回答。'
  + '标准图表无法表达的定性机制、空间形态、自由关系或综合示意，改用 svg_figure；首次使用 svg_figure 前先调用 svg_figure_guide。'
  + '如果已经决定使用图形表达，应实际调用工具，禁止用 Mermaid 画图：不要输出以 mermaid 标记的代码块，也不要输出 SVG、DOT、PlantUML 源码。'
  + '在本会话中，这些源码不会被渲染成图，用户只会看到源码；如果你正准备写 mermaid 代码块，请改调工具。这条禁令只针对用代码块画图，真正的代码照常写代码块。'
  + '看到图后只能二选一：满意就调用 publish_chart（不传任何参数）由插件发布；不满意就重新调用 draw_chart 或 svg_figure 重画。不要调用 read_image 再看一遍，不要写路径或 Markdown 图片行，也不要只写文字把图丢掉。图片永远以附件形式贴在工具调用的位置：想让图出现在某段之后，就在写完那段后调用 publish_chart；写「chart-….png」之类的本地文件名只会渲染成「图片无法预览」。如果判断图错了、不适合当前段落，必须立即重画；只有重画后仍无法表达时才改用文字，不能直接放弃。'

export const CHART_GUIDE_TOOL_DESCRIPTION = '获取 draw_chart 的绘图指南：传 type 一次返回该图型的画面说明、何时使用、真实示例、所在家族的选型对照与字段契约（JSON Schema）；不传 type 返回图型选择表、全部图型清单与通用规则。'
  + 'draw_chart 前必须先用本工具取得所选 type 的说明，否则 draw_chart 会拒绝执行；同一会话同一图型取得过一次即可。'
  + '返回内容只用于构造 draw_chart 参数，不要直接展示给用户。'

/**
 * Guide replies are cached per agent via guideSeen (visual-draft.ts); the same
 * record gates draw_chart, so a type is only drawable after its description
 * was delivered in this session.
 */

/** A short fallback when the full guide was already delivered in this context. */
const GUIDE_CORE = `## 绘图核心规则速查
- 图形服务于理解：选择能揭示结构、关系或数据差异的类型，不做装饰性配图。
- 忠实于已有认知：区分事实与假设、因果与相关、实测与估算；不虚构数据、比例、趋势或因果关系。
- 节点/标签使用当前回答语言；标题、单位、图例和条件说明按需补齐。
- 图形承担表达工作，正文负责证据、推导和不确定性，不要用文字把同一内容重讲一遍。
- 如果 draw_chart 能表达就优先用它；只有定性示意超出其能力时才用 svg_figure。
- 调用成功后工具直接返图；看过之后只能二选一：publish_chart（无参数）发布，或重新 draw_chart 重画。不要写路径或 Markdown 图片行，也不要只写文字把图丢掉；本地文件名在对话里无法解析，图片的位置由 publish_chart 的调用时机决定；失败时按错误修正参数或退化为文字/表格，不无限重试。`

function chartCatalog(): string {
  const lines = CHART_TYPES.map((type) => {
    const entry = CHART_USAGE[type]
    const required = (CHART_DATA_SCHEMAS[type].required ?? []) as string[]
    return `- ${type}（${entry.name}）：${entry.brief} · 必需字段: ${required.join(', ')}`
  })
  return ['## 支持的图型清单', ...lines,
    '## 通用规则', CATALOG_RULES, XY_TABLE, GRAPH_TABLE,
    '确定类型后，调用 draw_chart_guide 并传 type，一次取得该图型的画面说明、适用场景、示例与完整 JSON Schema。',
    '示例只说明字段形状，不要复制其中的标签或数值：',
    '{"type":"bar","data":{"labels":["A","B"],"values":[10,20]},"lang":"zh","title":"对比"}',
    '{"type":"flow","data":{"nodes":[{"id":"a","label":"输入"},{"id":"b","label":"输出"}],"edges":[{"from":"a","to":"b"}]},"lang":"zh"}',
  ].join('\n')
}

/** Build one guide reply, honoring what this agent already received. */
export function chartGuideText(type: string | undefined, agent?: unknown): string {
  const seen = guideSeen(agent)
  const parts: string[] = []
  const firstGuide = !seen.has('guide')
  if (firstGuide) { seen.add('guide'); parts.push(DRAWING_GUIDE) } else { parts.push(GUIDE_CORE) }
  if (type === undefined) {
    parts.push(chartCatalog())
    if (!firstGuide) parts.push('完整指南已在本会话早先提供；若上文仍可见就直接复用，否则以上述要点为准。')
    return parts.join('\n\n')
  }
  const entry = CHART_USAGE[type]
  if (entry === undefined) return `不支持的图型：${type}。支持：${CHART_TYPES.join('、')}。`
  seen.add(`type:${type}`)
  const table = familyTable(type)
  if (table !== undefined) parts.push(table)
  if (familyOf(type) === 'graph') parts.push(GRAPH_COMMON)
  if (familyOf(type) === 'map') parts.push(MAP_COMMON)
  parts.push(entry.block)
  const schema = CHART_DATA_SCHEMAS[type]
  parts.push(`## ${type} 的 data 契约\n${JSON.stringify(schema)}`)
  parts.push(`调用形状：{"type":"${type}","data":{…},"lang":"zh"}。取得说明后即可调用 draw_chart。`)
  return parts.join('\n\n')
}

export function chartDirectory(): string { return resolve(ROOT, '..', '_logs', 'diagrams') }
export function pythonPath(): string {
  if (process.env.BREASEEK_PYTHON) return process.env.BREASEEK_PYTHON
  const venv = join(process.env.BREASEEK_HOME || join(homedir(), '.breaseek'), 'chart-python')
  const candidates = [
    process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python'),
    join(ROOT, '..', '_logs', 'chart-python', 'Scripts', 'python.exe'),
    ...['Python313', 'Python312', 'Python311', 'Python310'].map(v => join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', v, 'python.exe')),
  ]
  return candidates.find(existsSync) ?? (process.platform === 'win32' ? 'py' : 'python3')
}

export class ChartWorker {
  child: ChildProcessWithoutNullStreams | null = null
  pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  queue: Promise<any> = Promise.resolve()
  idle: ReturnType<typeof setTimeout> | undefined
  stderr = ''
  closed = false
  onStart: (() => void) | undefined
  directory: string
  executable: string
  timeoutMs: number
  idleMs: number
  constructor(directory = chartDirectory(), executable = pythonPath(), timeoutMs = 120_000, idleMs = 600_000) {
    this.directory = directory; this.executable = executable; this.timeoutMs = timeoutMs; this.idleMs = idleMs
  }
  start(): void {
    if (this.child) return
    this.onStart?.()
    mkdirSync(this.directory, { recursive: true })
    const python = this.executable
    const args = [...(python === 'py' ? ['-3'] : []), '-u', join(ROOT, 'tools', 'render_server.py')]
    const child = spawn(python, args, { windowsHide: true, env: {
      ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      MPLCONFIGDIR: join(dirname(this.directory), 'mplcache'),
      CARTOPY_DATA_DIR: process.env.CARTOPY_DATA_DIR ?? join(dirname(this.directory), 'cartopy'),
    } })
    this.child = child; this.stderr = ''
    child.stderr.on('data', b => { this.stderr = (this.stderr + b.toString()).slice(-4000) })
    const fail = (error: Error) => {
      if (this.child !== child) return
      this.child = null
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error) }
      this.pending.clear()
    }
    child.on('error', e => fail(new Error(`画图服务启动失败：${e.message}；设置 BREASEEK_PYTHON`)))
    child.stdin.on('error', e => fail(e))
    child.on('exit', code => fail(new Error(`画图服务退出 (${code}): ${this.stderr}`)))
    createInterface({ input: child.stdout }).on('line', line => {
      try {
        const v = JSON.parse(line); const p = this.pending.get(v.id)
        if (!p) return
        clearTimeout(p.timer); this.pending.delete(v.id)
        if (v.error) p.resolve({ error: v.error }); else p.resolve(v)
      } catch { fail(new Error('画图服务返回了无效 JSON')); child.kill() }
    })
  }
  async request(spec: any): Promise<any> {
    if (this.closed) throw new Error('画图服务已关闭')
    this.start()
    const id = randomUUID().replace(/-/g, '').slice(0, 10)
    const output = join(this.directory, `chart-${id}.png`)
    return await new Promise((resolveResult, reject) => {
      const timer = setTimeout(() => { this.stop(); reject(new Error('画图超时')) }, this.timeoutMs)
      this.pending.set(id, { resolve: resolveResult, reject, timer })
      this.child!.stdin.write(JSON.stringify({ id, spec, output }) + '\n')
    })
  }
  draw(input: any): Promise<any> {
    const spec = normalizeChart(input)
    const run = async () => {
      const started = performance.now()
      clearTimeout(this.idle)
      try {
        let result: any
        for (let attempt = 0; attempt < 3; attempt++) {
          try { result = await this.request(spec); break } catch (e) { if (attempt === 2 || this.closed) throw e }
        }
        if (result.error) throw new Error(result.error)
        const path = result.path
        if (resolve(path) !== resolve(this.directory, `chart-${result.id}.png`)) throw new Error('invalid output path')
        if (!readFileSync(path).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('invalid PNG')
        return { ...result, total_ms: Math.round((performance.now() - started) * 10) / 10, bytes: statSync(path).size, markdown: figureMarkdown(spec.title, path) }
      } finally {
        if (!this.closed) { this.idle = setTimeout(() => this.stop(), this.idleMs); this.idle.unref() }
      }
    }
    const task = this.queue.then(run)
    this.queue = task.catch(() => {})
    return task
  }
  stop(): void {
    clearTimeout(this.idle)
    const child = this.child; this.child = null
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('画图服务已停止')) }
    this.pending.clear(); child?.kill()
  }
  close(): void { this.closed = true; this.stop() }
}

const PUBLISHED_IMAGE_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string' },
    bytes: { type: 'number' },
    width: { type: 'number' },
    height: { type: 'number' },
    name: { type: 'string' },
  },
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
}
export const PUBLISH_CHART_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {},
}
const PUBLISHED_CHART_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    chart_id: { type: 'string' },
    image: PUBLISHED_IMAGE_SCHEMA,
  },
  required: ['chart_id'],
}

/**
 * Strip fields the model could turn into a Markdown image reference: the
 * attachment name is the on-disk file name, and a Markdown line citing it
 * renders as an unresolvable path ("图片无法预览") because the file lives
 * outside the workspace. The image itself is delivered as an attachment block.
 */
function toolChartValue(value: any): any {
  if (value.image === undefined) return { chart_id: value.chart_id }
  // `undefined` is not JSON: an own `name: undefined` key makes the whole tool
  // result fail DSH's lossless-JSON snapshot (the tool then reports
  // "value is not lossless JSON"). Drop the key instead of blanking it.
  const { name: _ignoredName, ...image } = value.image
  return { chart_id: value.chart_id, image }
}

/**
 * Turn a chart file into a durable image block.
 *
 * The model never passes a path or id in the normal flow: `draw_chart` returns
 * the image itself for review, and the per-agent last chart is kept for the
 * argument-less `publish_chart`. This function is the shared attach step.
 */
export async function publishChartValue(directory: string, chartId: unknown, attachments: any): Promise<any> {
  const id = String(chartId ?? '').trim()
  if (!/^[0-9a-f]{10}$/.test(id)) throw new Error('图表编号无效，请重新调用 draw_chart')
  const path = join(directory, `chart-${id}.png`)
  if (!existsSync(path)) throw new Error(`找不到图表 ${id}；请重新调用 draw_chart`)
  const data = readFileSync(path)
  if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`图表 ${id} 不是有效 PNG`)
  if (typeof attachments?.saveImage !== 'function') throw new Error('当前会话没有附件服务，无法把图表贴进对话')
  const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: basename(path) })
  return {
    chart_id: id,
    path: path.replace(/\\/gu, '/'),
    image: {
      attachmentId: ref.attachmentId,
      mediaType: ref.mediaType,
      bytes: ref.bytes,
      width: ref.width,
      height: ref.height,
      ...ref.name === undefined ? {} : { name: ref.name },
    },
  }
}

export function registerChartTool(ctx: any, worker = new ChartWorker(), drafts = new VisualDraftStore()): ChartWorker {
  worker.onStart = () => ctx.logger?.info?.('画图服务启动中')
  try {
    ctx.tools.register({
      name: 'draw_chart_guide',
      description: CHART_GUIDE_TOOL_DESCRIPTION,
      parameters: { type: 'object', properties: { type: { type: 'string', enum: CHART_TYPES, description: 'Optional: return this chart type\'s exact data schema.' } }, additionalProperties: false },
      output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
      execute: async (args: any, exec: any) => chartGuideText(args?.type, exec?.agent),
    })
  } catch (error) {
    ctx.logger?.warn?.(`draw_chart_guide 注册失败：${String((error as Error)?.message ?? error)}`)
  }
  ctx.tools.register({ name: 'draw_chart', description: CHART_TOOL_DESCRIPTION, parameters: CHART_PARAMETERS,
    output: {
      schema: PUBLISHED_CHART_SCHEMA,
      render: (_args: unknown, value: any) => [
        { type: 'text', text: '待审图已生成。请直接查看这张图：满意就调用 publish_chart（不传参数）发布；不满意就重新调用 draw_chart 重画。如果判断图错了或不适合当前段落，必须立即重画，不能只写文字结束。发布后图片以附件形式贴在 publish_chart 的调用位置；不要写图片路径或 Markdown 图片行——本地文件名在对话里无法解析，用户只会看到「图片无法预览」。' },
        ...value.image === undefined ? [] : [{ type: 'image', attachment: value.image }],
      ],
    },
    execute: async (args: any, exec: any) => {
      // Prerequisite gate: a type whose guide was never delivered is rejected
      // with the exact recovery call instead of being rendered blind. Type is
      // read from the normalized spec so an inferred type gates correctly too.
      let spec: any
      try { spec = normalizeChart(args) } catch (e) { throw new Error(`draw_chart 拒绝这张图：${(e as Error).message}`) }
      if (gateable(exec?.agent) && !guideSeen(exec.agent).has(`type:${spec.type}`)) {
        throw new Error(`尚未取得 ${spec.type} 的图型说明，本次调用被拒绝、没有渲染。先调用 draw_chart_guide 并传 type="${spec.type}"，取得画面说明、适用场景与字段契约后，再调用 draw_chart。`)
      }
      drafts.delete(exec)
      try {
        const r = await worker.draw(args)
        const value = toolChartValue(await publishChartValue(worker.directory, r.id, ctx.get?.('attachments')))
        drafts.set(exec, value)
        return value
      } catch (e) { throw new Error(`draw_chart 拒绝这张图：${(e as Error).message}`) }
    },
  })
  ctx.tools.register({
    name: 'publish_chart',
    description: '发布刚刚由 draw_chart 或 svg_figure 生成、并且已经看过的图。只在确认图可用后调用，不需要任何参数；插件会把最后一张待审图作为图片贴出。发布是一次性的：发布后待审图即清空，同一张图不能重复发布，再次调用会被拒绝并要求重画；需要新图就重新调用 draw_chart 或 svg_figure。不要传 chart_id、路径或 Markdown。',
    parameters: PUBLISH_CHART_SCHEMA,
    output: {
      schema: PUBLISHED_CHART_SCHEMA,
      render: (_args: unknown, value: any) => [
        { type: 'text', text: '已发布图表。图片已贴在本条消息的位置；正文中不要再用它的文件名或 Markdown 图片行引用它。' },
        ...value.image === undefined ? [] : [{ type: 'image', attachment: value.image }],
      ],
    },
    execute: async (_args: any, exec: any) => {
      const value = drafts.take(exec)
      if (value === undefined) {
        const published = lastPublishedChart(exec?.agent)
        if (published !== undefined) {
          throw new Error(`这张图已经发布过了（图表 ${published.chart_id}），图片已贴在当时 publish_chart 的位置，同一张图不会再次发布。要出新图，请重新调用 draw_chart 或 svg_figure 画一张不同的图，看过后再 publish_chart。`)
        }
        throw new Error('没有可发布的待审图；请先调用 draw_chart 或 svg_figure')
      }
      if (value.image === undefined) throw new Error('这张图没有可用的图片附件；请重新生成')
      recordPublished(exec?.agent, value)
      return value
    },
  })
  ctx.on('dispose', () => { drafts.clear(); worker.close() })
  return worker
}
