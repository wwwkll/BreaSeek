/** Structured chart tool and a lazy, serial stdio Python worker. No web server. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { dirname, basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { figureMarkdown, applySvgChanges, reviseFigureSource, svgTargets } from './figure.ts'
import { DRAWING_GUIDE } from './visual.ts'
import { VisualDraftStore, guideSeen, gateable } from './visual-draft.ts'
import type { VisualDraft, VisualSource } from './visual-draft.ts'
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
    // `states` turns the matrix into a qualitative category grid (0..N-1 are
    // state indices, never measurements). The renderer draws discrete cells and
    // a labelled legend, not a continuous colour scale.
    props = { matrix, labels: strings, states: { ...strings, minItems: 2, maxItems: 6, description: 'Qualitative state names; matrix values are 0..N-1 state indices, not measurements.' } }; required = ['matrix', 'labels']
  } else if (type === 'bubble') {
    props = { x: numbers, y: numbers, size: numbers }; required = ['x', 'y', 'size']
  } else if (type === 'state_bands') {
    props = { x: numbers, y: numbers, states: strings }; required = ['x', 'y', 'states']
  } else if (type === 'small_multiples') {
    props = { panels: list(object({ title: str, x: numbers, y: numbers }, ['title', 'x', 'y']), 12), columns: { type: 'integer', minimum: 1, maximum: 4 } }; required = ['panels']
  } else if (type === 'quadrant') {
    // Numeric coordinates stay the default. `items` is the qualitative form:
    // the model gives only each item's quadrant class, and the program places
    // the labels inside the corresponding region (no invented coordinates).
    props = {
      x: numbers, y: numbers, x_split: num, y_split: num,
      names: { ...strings, minItems: 4, maxItems: 4 },
      items: list(object({ label: str, quadrant: { type: 'integer', minimum: 0, maximum: 3 } }, ['label', 'quadrant']), 40),
    }; required = ['names']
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
      legend: list(object({ label: str, group: str }, ['label']), 6),
    }; required = ['nodes', 'edges']
  } else if (['flow', 'decision', 'architecture', 'state_machine', 'dependency', 'tree'].includes(type)) {
    props = {
      nodes: list(object({ id: str, label: str, kind: { type: 'string', enum: ['process', 'decision', 'start', 'end'] }, group: str }, ['id', 'label']), 60),
      edges: list(object({ from: str, to: str, label: str, dashed: { type: 'boolean' } }, ['from', 'to']), 120),
      direction: { type: 'string', enum: ['LR', 'TB'] },
      // Semantic legend for grouped diagrams (lanes/stages): each entry names
      // what a group means. Positions and swatch colours stay program-owned.
      legend: list(object({ label: str, group: str }, ['label']), 6),
    }; required = ['nodes', 'edges']
  } else if (type === 'sequence') {
    props = {
      participants: strings,
      messages: list(object({ from: str, to: str, label: str, dashed: { type: 'boolean' } }, ['from', 'to', 'label']), 60),
      blocks: list(object({ label: str, start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 0 } }, ['label', 'start', 'end']), 10),
      // Lanes group participants (human side / automated side / external).
      groups: list(object({ label: str, participants: strings }, ['label', 'participants']), 6),
    }; required = ['participants', 'messages']
  } else if (type === 'gantt') {
    props = {
      tasks: list(object({ label: str, start: num, end: num }, ['label', 'start', 'end'])),
      // Vertical acceptance/phase boundaries and point milestones; both accept
      // the same year/quarter/month notation as task starts.
      stages: list(object({ label: str, start: num, end: num }, ['label', 'start', 'end']), 12),
      milestones: list(object({ label: str, at: num }, ['label', 'at']), 12),
    }; required = ['tasks']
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
  // Layout hints are normally produced by `revise_chart`, not written by the
  // model. They stay optional so a revision can re-validate the whole spec.
  layout: object({
    font_scale: { type: 'number', minimum: 0.75, maximum: 1.6 },
    title_scale: { type: 'number', minimum: 0.75, maximum: 1.6 },
    note_scale: { type: 'number', minimum: 0.75, maximum: 1.6 },
    spacing: { type: 'number', minimum: 0.7, maximum: 2 },
    wrap: { type: 'integer', minimum: 8, maximum: 40 },
    node_order: list(str, 60),
    group_order: list(str, 30),
  }, []),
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
  if (chart.type === 'gantt') {
    for (const [key, startKey, endKey] of [['stages', 'start', 'end']] as const) {
      if (!Array.isArray(data[key])) continue
      data[key] = data[key].map((item: any) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item
        const next = { ...item }
        next[startKey] = ganttYear(next[startKey])
        next[endKey] = ganttYear(next[endKey])
        return next
      })
    }
    if (Array.isArray(data.milestones)) {
      data.milestones = data.milestones.map((item: any) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item
        const next = { ...item }
        if (next.at === undefined && typeof next.start === 'number') next.at = next.start
        next.at = ganttYear(next.at)
        delete next.start
        return next
      })
    }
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
    if (type === 'quadrant') {
      // Either two real numeric dimensions, or the qualitative item/class form.
      // Mixing them silently would make the axes disagree with the placement.
      const hasX = data.x !== undefined
      const hasY = data.y !== undefined
      const hasItems = data.items !== undefined
      if (hasItems && (hasX || hasY)) errors.push('data: quadrant 只能二选一——要么给 x/y 数值，要么给 items 定性条目')
      else if (!hasItems && !(hasX && hasY)) errors.push('data: quadrant 需要 x/y 数值数组，或 items=[{label, quadrant 0-3}] 定性条目')
    }
  }
  if (errors.length > 0) {
    const shown = errors.slice(0, 12)
    const more = errors.length > shown.length ? `；另有 ${errors.length - shown.length} 处` : ''
    throw new Error(`参数有 ${errors.length} 处问题：${shown.join('；')}${more}`)
  }
  return { ...normalized, lang: normalized.lang ?? 'zh' }
}

/**
 * Stable editable targets of one structured spec. Revisions address these ids
 * instead of positions, so a later program re-layout cannot move a change to
 * the wrong element.
 */
export function chartTargets(spec: any): string[] {
  const type = spec?.type
  const data = spec?.data ?? {}
  const out = new Set<string>()
  const graph = ['flow', 'decision', 'architecture', 'state_machine', 'dependency', 'tree', 'mindmap'].includes(type)
  if (graph) {
    for (const node of Array.isArray(data.nodes) ? data.nodes : []) {
      if (typeof node?.id === 'string' && node.id !== '') out.add(`node:${node.id}`)
      if (typeof node?.group === 'string' && node.group !== '') out.add(`group:${node.group}`)
    }
    for (const edge of Array.isArray(data.edges) ? data.edges : []) {
      if (typeof edge?.from === 'string' && typeof edge?.to === 'string') out.add(`edge:${edge.from}->${edge.to}`)
    }
    for (const item of Array.isArray(data.legend) ? data.legend : []) out.add(`legend:${item?.label}`)
  } else if (type === 'sequence') {
    for (const name of Array.isArray(data.participants) ? data.participants : []) out.add(`participant:${name}`)
    for (let i = 0; i < (data.messages?.length ?? 0); i++) out.add(`message:${i}`)
    for (let i = 0; i < (data.blocks?.length ?? 0); i++) out.add(`block:${i}`)
    for (let i = 0; i < (data.groups?.length ?? 0); i++) out.add(`group:${i}`)
  } else if (type === 'gantt') {
    for (let i = 0; i < (data.tasks?.length ?? 0); i++) out.add(`task:${i}`)
    for (let i = 0; i < (data.stages?.length ?? 0); i++) out.add(`stage:${i}`)
    for (let i = 0; i < (data.milestones?.length ?? 0); i++) out.add(`milestone:${i}`)
  } else if (type === 'heatmap') {
    for (let i = 0; i < (data.labels?.length ?? 0); i++) out.add(`label:${i}`)
    for (let i = 0; i < (data.states?.length ?? 0); i++) out.add(`state:${i}`)
  } else if (type === 'quadrant') {
    for (let i = 0; i < (data.items?.length ?? 0); i++) out.add(`item:${i}`)
  } else if (Array.isArray(data.labels)) {
    for (let i = 0; i < data.labels.length; i++) out.add(`label:${i}`)
    for (let i = 0; i < (data.series?.length ?? 0); i++) out.add(`series:${i}`)
    for (let i = 0; i < (data.panels?.length ?? 0); i++) out.add(`panel:${i}`)
  }
  return [...out]
}

const GRAPH_TYPES = ['flow', 'decision', 'architecture', 'state_machine', 'dependency', 'tree', 'mindmap']

/** Clamp one layout multiplier into the validated range. */
function boundedNumber(value: unknown, min: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value)
  return Math.min(max, Math.max(min, Math.round(number * 100) / 100))
}

function shiftItem(list: any[], index: number, delta: number): boolean {
  const target = index + delta
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return false
  const [item] = list.splice(index, 1)
  list.splice(target, 0, item)
  return true
}

/**
 * Apply restricted revisions to a copy of one structured spec.
 *
 * Only text/label/legend/font/spacing/wrap and ordering changes are accepted:
 * the model supplies semantics (a stable id and the new words), the program
 * owns layout. Positions, colours and geometry are never accepted, so a
 * revision cannot inject code, files or arbitrary SVG/JSON.
 */
export function applyChartChanges(spec: any, changes: unknown): { spec: any; targets: string[]; changed: boolean; applied: string[] } {
  if (!Array.isArray(changes) || changes.length === 0) throw new Error('changes 至少需要一项修订操作')
  if (changes.length > 20) throw new Error('changes 一次最多 20 项修订操作')
  const next = JSON.parse(JSON.stringify(spec ?? {}))
  const before = JSON.stringify(next)
  const problems: string[] = []
  const applied: string[] = []
  const data = next.data ?? {}
  const type = next.type
  const known = chartTargets(next)
  const unknownTarget = (target: string): string => {
    const shown = known.slice(0, 12)
    return `找不到修订目标 ${target}；可修订目标：${shown.join('、')}${known.length > shown.length ? `…（共 ${known.length} 个）` : ''}`
  }
  const layout = (): any => { if (!next.layout || typeof next.layout !== 'object') next.layout = {}; return next.layout }

  const moveBy = (target: string, dx: number, dy: number): string | undefined => {
    const delta = dy !== 0 ? Math.sign(dy) : Math.sign(dx)
    if (delta === 0) return `${target}: dx/dy 不能同时为 0`
    if (GRAPH_TYPES.includes(type)) {
      if (target.startsWith('group:')) {
        const name = target.slice('group:'.length)
        const groups: string[] = Array.isArray(data.nodes) ? [...new Set(data.nodes.map((n: any) => n?.group).filter((g: any) => typeof g === 'string' && g !== ''))] : []
        if (!groups.includes(name)) return unknownTarget(target)
        const order = (layout().group_order as string[] | undefined) ?? groups
        const index = order.indexOf(name)
        if (!shiftItem(order, index, delta)) return `${target}: 已经在同组顺序的${delta < 0 ? '最前' : '最后'}，无法继续移动`
        layout().group_order = order
        return undefined
      }
      if (!target.startsWith('node:')) return `关系图只支持移动 node:<id> 或 group:<组名>，收到 ${target}`
      const id = target.slice('node:'.length)
      const nodes: any[] = Array.isArray(data.nodes) ? data.nodes : []
      const index = nodes.findIndex((node: any) => node?.id === id)
      if (index < 0) return unknownTarget(target)
      if (!shiftItem(nodes, index, delta)) return `${target}: 已经在节点顺序的${delta < 0 ? '最前' : '最后'}，无法继续移动`
      // The program still owns coordinates: this only changes the declaration
      // order the layout engine sees, not an absolute position.
      data.nodes = nodes
      return undefined
    }
    if (type === 'sequence') {
      if (!target.startsWith('participant:')) return `时序图只支持移动 participant:<名称>，收到 ${target}`
      const name = target.slice('participant:'.length)
      const people: string[] = Array.isArray(data.participants) ? data.participants : []
      const index = people.indexOf(name)
      if (index < 0) return unknownTarget(target)
      if (!shiftItem(people, index, delta)) return `${target}: 已经在参与者顺序的${delta < 0 ? '最前' : '最后'}，无法继续移动`
      data.participants = people
      return undefined
    }
    if (type === 'gantt') {
      if (!target.startsWith('task:')) return `甘特图只支持移动 task:<下标>，收到 ${target}`
      const index = Number(target.slice('task:'.length))
      if (!Number.isInteger(index) || !Array.isArray(data.tasks) || index < 0 || index >= data.tasks.length) return unknownTarget(target)
      if (!shiftItem(data.tasks, index, delta)) return `${target}: 已经在任务顺序的${delta < 0 ? '最前' : '最后'}，无法继续移动`
      return undefined
    }
    return `图型 ${type} 不支持移动操作；可改标题、文本、字号或间距`
  }

  const setText = (target: string, text: string): string | undefined => {
    if (GRAPH_TYPES.includes(type)) {
      if (target.startsWith('node:')) {
        const id = target.slice('node:'.length)
        const node = (Array.isArray(data.nodes) ? data.nodes : []).find((item: any) => item?.id === id)
        if (!node) return unknownTarget(target)
        node.label = text
        return undefined
      }
      if (target.startsWith('edge:')) {
        const pair = target.slice('edge:'.length)
        const cut = pair.indexOf('->')
        if (cut < 1) return unknownTarget(target)
        const from = pair.slice(0, cut); const to = pair.slice(cut + 2)
        const edge = (Array.isArray(data.edges) ? data.edges : []).find((item: any) => item?.from === from && item?.to === to)
        if (!edge) return unknownTarget(target)
        edge.label = text
        return undefined
      }
      if (target.startsWith('legend:')) {
        const label = target.slice('legend:'.length)
        const item = (Array.isArray(data.legend) ? data.legend : []).find((entry: any) => entry?.label === label)
        if (!item) return unknownTarget(target)
        item.label = text
        return undefined
      }
      if (target.startsWith('group:')) {
        const name = target.slice('group:'.length)
        const affected = (Array.isArray(data.nodes) ? data.nodes : []).filter((node: any) => node?.group === name)
        if (affected.length === 0) return unknownTarget(target)
        for (const node of affected) node.group = text
        for (const entry of Array.isArray(data.legend) ? data.legend : []) if (entry?.group === name) entry.group = text
        return undefined
      }
      return unknownTarget(target)
    }
    if (type === 'sequence') {
      if (target.startsWith('participant:')) {
        const name = target.slice('participant:'.length)
        const people: string[] = Array.isArray(data.participants) ? data.participants : []
        const index = people.indexOf(name)
        if (index < 0) return unknownTarget(target)
        people[index] = text
        data.participants = people
        for (const message of Array.isArray(data.messages) ? data.messages : []) {
          if (message?.from === name) message.from = text
          if (message?.to === name) message.to = text
        }
        for (const group of Array.isArray(data.groups) ? data.groups : []) {
          if (Array.isArray(group?.participants)) group.participants = group.participants.map((p: string) => p === name ? text : p)
        }
        return undefined
      }
      if (target.startsWith('message:')) {
        const index = Number(target.slice('message:'.length))
        if (!Number.isInteger(index) || !Array.isArray(data.messages) || !data.messages[index]) return unknownTarget(target)
        data.messages[index].label = text
        return undefined
      }
      if (target.startsWith('block:')) {
        const index = Number(target.slice('block:'.length))
        if (!Number.isInteger(index) || !Array.isArray(data.blocks) || !data.blocks[index]) return unknownTarget(target)
        data.blocks[index].label = text
        return undefined
      }
      if (target.startsWith('group:')) {
        const index = Number(target.slice('group:'.length))
        if (!Number.isInteger(index) || !Array.isArray(data.groups) || !data.groups[index]) return unknownTarget(target)
        data.groups[index].label = text
        return undefined
      }
      return unknownTarget(target)
    }
    if (type === 'gantt') {
      const match = /^(task|stage|milestone):(\d+)$/.exec(target)
      if (!match) return unknownTarget(target)
      const list = match[1] === 'task' ? data.tasks : match[1] === 'stage' ? data.stages : data.milestones
      const item = Array.isArray(list) ? list[Number(match[2])] : undefined
      if (!item) return unknownTarget(target)
      item.label = text
      return undefined
    }
    if (type === 'heatmap') {
      if (target.startsWith('state:')) {
        const index = Number(target.slice('state:'.length))
        if (!Array.isArray(data.states) || !data.states[index]) return unknownTarget(target)
        const previous = data.states[index]
        data.states[index] = text
        for (const entry of Array.isArray(data.legend) ? data.legend : []) if (entry?.label === previous) entry.label = text
        return undefined
      }
      if (target.startsWith('label:')) {
        const index = Number(target.slice('label:'.length))
        if (!Array.isArray(data.labels) || !data.labels[index]) return unknownTarget(target)
        data.labels[index] = text
        return undefined
      }
      return unknownTarget(target)
    }
    if (type === 'quadrant' && target.startsWith('item:')) {
      const index = Number(target.slice('item:'.length))
      if (!Array.isArray(data.items) || !data.items[index]) return unknownTarget(target)
      data.items[index].label = text
      return undefined
    }
    if (target.startsWith('label:')) {
      const index = Number(target.slice('label:'.length))
      if (!Array.isArray(data.labels) || !data.labels[index]) return unknownTarget(target)
      data.labels[index] = text
      return undefined
    }
    if (target.startsWith('series:')) {
      const index = Number(target.slice('series:'.length))
      if (!Array.isArray(data.series) || !data.series[index]) return unknownTarget(target)
      data.series[index].label = text
      return undefined
    }
    if (target.startsWith('panel:')) {
      const index = Number(target.slice('panel:'.length))
      if (!Array.isArray(data.panels) || !data.panels[index]) return unknownTarget(target)
      data.panels[index].title = text
      return undefined
    }
    return unknownTarget(target)
  }

  for (const [index, change] of changes.entries()) {
    const where = `changes[${index}]`
    if (!change || typeof change !== 'object' || Array.isArray(change)) { problems.push(`${where}: 必须是对象`); continue }
    const op = change.op
    if (typeof op !== 'string') { problems.push(`${where}.op: 缺少操作名`); continue }
    if (op === 'set_title' || op === 'set_footnote' || op === 'set_legend') {
      const limit = op === 'set_footnote' ? 500 : 200
      if (typeof change.text !== 'string' || change.text.trim() === '' || change.text.length > limit) {
        problems.push(`${where}.text: 需要 1–${limit} 个字符`)
        continue
      }
      if (op === 'set_title') next.title = change.text
      else if (op === 'set_footnote') next.footnote = change.text
      else next.legend_title = change.text
      applied.push(op)
      continue
    }
    if (op === 'set_text') {
      if (typeof change.target !== 'string' || change.target.trim() === '') { problems.push(`${where}.target: 需要目标 id`); continue }
      if (typeof change.text !== 'string' || change.text.trim() === '' || change.text.length > 200) {
        problems.push(`${where}.text: 需要 1–200 个字符`)
        continue
      }
      const problem = setText(change.target.trim(), change.text)
      if (problem !== undefined) problems.push(`${where}: ${problem}`)
      else applied.push(op)
      continue
    }
    if (op === 'set_text_size') {
      const scale = Number(change.scale)
      if (!Number.isFinite(scale) || scale < 0.75 || scale > 1.6) { problems.push(`${where}.scale: 需要在 0.75–1.6 之间`); continue }
      const target = typeof change.target === 'string' ? change.target : 'all'
      const key = target === 'title' || target === 'labels' || target === 'footnote' || target === 'all' ? target : ''
      if (key === '') { problems.push(`${where}.target: 只能是 all / title / labels / footnote`); continue }
      const current = key === 'all' ? next.layout?.font_scale ?? 1 : key === 'title' ? next.layout?.title_scale ?? 1 : key === 'labels' ? next.layout?.font_scale ?? 1 : next.layout?.note_scale ?? 1
      const value = boundedNumber(current * scale, 0.75, 1.6)
      if (key === 'title') layout().title_scale = value
      else if (key === 'footnote') layout().note_scale = value
      else layout().font_scale = value
      applied.push(op)
      continue
    }
    if (op === 'move_node') {
      if (typeof change.target !== 'string' || change.target.trim() === '') { problems.push(`${where}.target: 需要目标 id`); continue }
      const dx = Number(change.dx ?? 0); const dy = Number(change.dy ?? 0)
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 600 || Math.abs(dy) > 600) {
        problems.push(`${where}: dx/dy 需要有限数值（±600 以内）`)
        continue
      }
      const problem = moveBy(change.target.trim(), dx, dy)
      if (problem !== undefined) problems.push(`${where}: ${problem}`)
      else applied.push(op)
      continue
    }
    if (op === 'set_spacing') {
      const value = Number(change.value)
      if (!Number.isFinite(value) || value < 0.7 || value > 2) { problems.push(`${where}.value: 需要在 0.7–2 之间`); continue }
      layout().spacing = boundedNumber(value, 0.7, 2)
      applied.push(op)
      continue
    }
    if (op === 'set_wrap') {
      const value = Number(change.value)
      if (!Number.isInteger(value) || value < 8 || value > 40) { problems.push(`${where}.value: 需要 8–40 的整数`); continue }
      layout().wrap = value
      applied.push(op)
      continue
    }
    problems.push(`${where}.op: 不支持 ${op}；可用 set_title / set_footnote / set_legend / set_text / set_text_size / move_node / set_spacing / set_wrap`)
  }
  if (problems.length > 0) {
    throw new Error(`修订参数有 ${problems.length} 处问题：${problems.slice(0, 12).join('；')}${problems.length > 12 ? `；另有 ${problems.length - 12} 处` : ''}`)
  }
  if (next.layout && Object.keys(next.layout).length === 0) delete next.layout
  const changed = JSON.stringify(next) !== before
  return { spec: next, targets: chartTargets(next), changed, applied }
}

/** One restricted revision operation accepted by `revise_chart`. */
const REVISE_CHANGE_SCHEMA = object({
  op: { type: 'string', enum: ['set_title', 'set_footnote', 'set_legend', 'set_text', 'set_text_size', 'move_node', 'set_spacing', 'set_wrap'] },
  target: { type: 'string', maxLength: 200, description: 'Stable target id, e.g. node:review, edge:a->b, group:人工, participant:用户, task:0, label:2, or an SVG element id.' },
  text: { type: 'string', maxLength: 500 },
  scale: num, value: num, dx: num, dy: num,
}, ['op'])

export const REVISE_CHART_PARAMETERS = object({
  draft_id: { type: 'string', minLength: 1, maxLength: 64 },
  base_revision: { type: 'integer', minimum: 1 },
  changes: list(REVISE_CHANGE_SCHEMA, 20),
}, ['draft_id', 'base_revision', 'changes'])


/** Layer-2 selection description: what the tool is for, not how to build data. */
export const CHART_TOOL_DESCRIPTION = '用于生成可直接展示给用户的图表及结构化视觉内容。'
  + '当需要直观表达数据比较、变化趋势、分布、系统结构、因果关系、流程路径或决策过程时，主动考虑使用本工具。'
  + `支持的类型：${CHART_TYPES.join('、')}。`
  + '硬性流程：先调用 draw_chart_guide 并传 type，取得该图型的画面说明、适用场景与字段契约，再调用本工具；未取得说明的调用会被直接拒绝，不会渲染。不确定选哪种图型时，先调用 draw_chart_guide（不传 type）取得选择表与图型清单。'
  + '根据 type 构造 data。调用成功后工具直接把图返回给你，不会自动贴进回答。'
  + '可以先给出有依据、可独立理解的判断，到需要图来解释关系时再画；图还没有成功发布前，不要写「上图」「如图所示」，也不要把同一组信息在文字、表和图里重复三遍。'
  + '草稿只需局部修改时，用 revise_chart 传回返回的 draft_id、base_revision 和 changes，优先改标题、文本、字号、移动节点或分组、间距、换行、图例；结构不合适再整体重画。'
  + '标准图表无法表达的定性机制、空间形态、自由关系或综合示意，改用 svg_figure；首次使用 svg_figure 前先调用 svg_figure_guide。'
  + '如果已经决定使用图形表达，应实际调用工具，禁止用 Mermaid 画图：不要输出以 mermaid 标记的代码块，也不要输出 SVG、DOT、PlantUML 源码。'
  + '在本会话中，这些源码不会被渲染成图，用户只会看到源码；如果你正准备写 mermaid 代码块，请改调工具。这条禁令只针对用代码块画图，真正的代码照常写代码块。'
  + '看到图后只能二选一：满意就调用 publish_chart（不传任何参数）由插件发布；不满意就 revise_chart 局部修，或重新调用 draw_chart 或 svg_figure 重画。不要调用 read_image 再看一遍，不要写路径或 Markdown 图片行，也不要只写文字把图丢掉。图片永远以附件形式贴在工具调用的位置：想让图出现在某段之后，就在写完那段后调用 publish_chart；写「chart-….png」之类的本地文件名只会渲染成「图片无法预览」。如果判断图错了、不适合当前段落，必须立即修正或重画；只有重画后仍无法表达时才改用文字，不能直接放弃。'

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

/**
 * Capability notes appended after the shared per-type block. They describe the
 * optional fields added for semantic grouping (stages, lanes, legends,
 * qualitative states) without repeating the whole JSON schema in every call.
 */
const CHART_CAPABILITY_NOTES: Record<string, string> = {
  flow: `补充能力：阶段/人机分工用 group 圈出（group 相同的节点画在一个带标题的框里）；legend=[{label,group}] 说明每组的含义，颜色与位置由程序分配。示例：nodes 分到 "人工判断"/"自动执行" 两个 group。`,
  decision: `补充能力：判断分支用 kind:"decision"；分组/泳道用 group；legend=[{label,group}] 说明每组负责什么。`,
  architecture: `补充能力：分层/子系统用 group（每层一个 group，带标题框）；legend=[{label,group}] 说明层或子系统的职责；不要给坐标。`,
  state_machine: `补充能力：group 可圈出状态所属阶段；legend 说明阶段含义。起止节点写 kind:"start"/"end"。`,
  dependency: `补充能力：group 可按模块域分组；legend 说明分组含义；允许横向依赖与汇合，布局由程序决定。`,
  tree: `补充能力：层级用 edges 表达父子，每个子节点只连一个父节点；group 可按分支分组；legend 说明分组。示例：根→一级分类→二级指标。`,
  mindmap: `补充能力：层级用 edges 表达父子（必须恰好一个根、无回路）；group 仅作分区提示，布局由程序决定；主枝 3–8 条最清晰。`,
  sequence: `补充能力：blocks 已能圈出阶段（start/end 是消息下标）；groups=[{label,participants}] 给泳道做参与者分组（如 "用户侧"/"系统侧"），程序画分组标题与底色。`,
  heatmap: `补充能力：定性状态用 states=["成熟","部分可用","需人工","未知"]，matrix 里填 0..N-1 的状态下标；程序画离散色块、格内状态文字和状态图例，并注明这是定性分类，不是测量值。不要给相关性数字来伪装成测量结果。`,
  quadrant: `补充能力：纯定性比较用 items=[{label,quadrant:0-3}]，quadrant 0=左上、1=右上、2=左下、3=右下，与 names 的四个象限顺序一致；程序把标签放进对应区域并避让，不要编造 x/y 坐标。有真实数值时才用 x/y。`,
  gantt: `补充能力：stages=[{label,start,end}] 画阶段交界与阶段名；milestones=[{label,at}] 画里程碑点。时间可写 2026、2026-03、2026-Q2。`,
  grouped_bar: `补充能力：局部修订可用 series:<下标> 改系列名、label:<下标> 改类别名、set_legend 改图例标题。`,
  stacked_bar: `补充能力：局部修订可用 series:<下标> 改系列名、label:<下标> 改类别名、set_legend 改图例标题。`,
  pie: `补充能力：局部修订可用 label:<下标> 改扇区名、set_title/set_footnote 改图题与脚注。`,
  donut: `补充能力：局部修订可用 label:<下标> 改扇区名、set_title/set_footnote 改图题与脚注。`,
  bar: `补充能力：局部修订可用 label:<下标> 改类别名、set_wrap 调标签换行宽度。`,
  barh: `补充能力：局部修订可用 label:<下标> 改类别名、set_wrap 调标签换行宽度。`,
  waterfall: `补充能力：局部修订可用 label:<下标> 改步骤名、set_footnote 改脚注。`,
  small_multiples: `补充能力：局部修订可用 panel:<下标> 改面板标题。`,
}

/** On-demand text for editing the current unreviewed draft only. */
const REVISE_GUIDE = `## 局部修订（revise_chart）
首张图返回时会给出 draft_id、revision 和可修订目标（如 node:review、edge:a->b、group:人工、participant:用户、task:0、label:2，SVG 则是元素 id）。只需改一处时不要整张重画，用 revise_chart：
{"draft_id":"draft-1","base_revision":1,"changes":[{"op":"set_title","text":"新图题"},{"op":"set_text","target":"node:review","text":"复核"},{"op":"set_text_size","target":"labels","scale":1.1},{"op":"move_node","target":"node:review","dy":1},{"op":"set_spacing","value":1.2},{"op":"set_wrap","value":14},{"op":"set_legend","text":"图例标题"}]}
- 结构化图按稳定 id 修改规格后由程序重新布局；不接受坐标、颜色、数据增删或源码替换。move_node 只调整同一层/同组内的顺序，不保证像素位移。
- SVG 只支持对明确标注 id 的元素改文本、字号和整体位移（dx/dy 像素）；没有 id 的元素不能修订。
- 修订先落到副本上，成功才递增版本；提交旧 base_revision、跨会话/跨回合或发布后再修都会被拒绝。失败时原稿保留，按错误修正后重试。
- 完全没改动的请求会提示复用当前草稿，不重复渲染。看完修订后的图再 publish_chart；结构不合适就整体重画。`

function chartCatalog(): string {
  const lines = CHART_TYPES.map((type) => {
    const entry = CHART_USAGE[type]
    const required = (CHART_DATA_SCHEMAS[type].required ?? []) as string[]
    return `- ${type}: ${entry.brief} · 必需字段: ${required.join(', ')}`
  })
  return ['## 支持的图型与必需字段', ...lines,
    '## 通用规则', CATALOG_RULES, XY_TABLE, GRAPH_TABLE,
    REVISE_GUIDE,
    '确定类型后，调用 draw_chart_guide 并传 type，一次取得该图型的画面说明、适用场景、可选能力、示例与完整 JSON Schema。',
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
  // A repeated call adds nothing: the type contract is already in context. Keep
  // the reply short instead of re-sending the schema on every revision round.
  if (seen.has(`type:${type}`) && !firstGuide) {
    return `本轮已提供过 ${type} 的说明，可直接按上文的字段契约调用 draw_chart。需要改图用 revise_chart（draft_id + base_revision）；需要完整契约或换图型时再调用 draw_chart_guide。`
  }
  seen.add(`type:${type}`)
  const table = familyTable(type)
  if (table !== undefined) parts.push(table)
  if (familyOf(type) === 'graph') parts.push(GRAPH_COMMON)
  if (familyOf(type) === 'map') parts.push(MAP_COMMON)
  parts.push(entry.block)
  const capability = CHART_CAPABILITY_NOTES[type]
  if (capability !== undefined) parts.push(capability)
  const schema = CHART_DATA_SCHEMAS[type]
  parts.push(`## ${type} 的 data 契约\n${JSON.stringify(schema)}`)
  parts.push(`调用形状：{"type":"${type}","data":{…},"lang":"zh"}。取得说明后即可调用 draw_chart；生成后可用 revise_chart 按返回的草稿标识做局部修订。`)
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
  /** Resolves when the Python worker has finished imports and font warmup. */
  ready: Promise<any> | null = null
  private readyResolve: ((value: any) => void) | null = null
  /** Boot diagnostics printed by render_server.py on the ready line. */
  readyInfo: any = null
  private spawnedAt = 0
  constructor(directory = chartDirectory(), executable = pythonPath(), timeoutMs = 120_000, idleMs = 600_000) {
    this.directory = directory; this.executable = executable; this.timeoutMs = timeoutMs; this.idleMs = idleMs
  }
  /**
   * Start the worker early, without waiting for it or sending a request. The
   * guide call is the earliest reliable signal that the model is about to
   * generate drawing parameters, so its process start and font warmup overlap
   * that generation instead of being paid at draw time.
   */
  prepare(): void {
    if (this.closed) return
    try {
      this.start()
      if (this.idle === undefined) {
        this.idle = setTimeout(() => this.stop(), this.idleMs)
        this.idle.unref()
      }
    } catch { /* a failed warmup must not break the turn */ }
  }
  start(): void {
    if (this.child) return
    this.onStart?.()
    mkdirSync(this.directory, { recursive: true })
    const python = this.executable
    const args = [...(python === 'py' ? ['-3'] : []), '-u', join(ROOT, 'tools', 'render_server.py')]
    this.spawnedAt = performance.now()
    this.readyInfo = null
    this.ready = new Promise((resolveReady) => { this.readyResolve = resolveReady })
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
      this.ready = null
      // Release a draw that is waiting for the ready handshake so it fails
      // fast instead of sitting on the full handshake timeout.
      this.readyResolve?.(null)
      this.readyResolve = null
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error) }
      this.pending.clear()
    }
    child.on('error', e => fail(new Error(`画图服务启动失败：${e.message}；设置 BREASEEK_PYTHON`)))
    child.stdin.on('error', e => fail(e))
    child.on('exit', code => fail(new Error(`画图服务退出 (${code}): ${this.stderr}`)))
    createInterface({ input: child.stdout }).on('line', line => {
      let v: any
      try { v = JSON.parse(line) } catch { fail(new Error('画图服务返回了无效 JSON')); child.kill(); return }
      if (v !== null && v.ready === true) {
        this.readyInfo = { ...v, spawn_to_ready_ms: Math.round((performance.now() - this.spawnedAt) * 10) / 10 }
        this.readyResolve?.(this.readyInfo)
        return
      }
      try {
        const p = this.pending.get(v.id)
        if (!p) return
        clearTimeout(p.timer); this.pending.delete(v.id)
        if (v.error) p.resolve({ error: v.error }); else p.resolve(v)
      } catch { fail(new Error('画图服务返回了无效 JSON')); child.kill() }
    })
  }
  /** Wait for the ready handshake, but never longer than a real request would. */
  private waitReady(): Promise<any> {
    if (this.readyInfo !== null) return Promise.resolve(this.readyInfo)
    if (this.ready === null) return Promise.resolve(null)
    const ready = this.ready
    return Promise.race([
      ready,
      new Promise((resolveReady) => {
        const timer = setTimeout(() => resolveReady(null), Math.min(this.timeoutMs, 20_000))
        timer.unref?.()
      }),
    ])
  }
  async request(spec: any): Promise<{ value: any; readyMs: number; readyInfo: any }> {
    if (this.closed) throw new Error('画图服务已关闭')
    this.start()
    const readyStarted = performance.now()
    const readyInfo = await this.waitReady()
    const readyMs = Math.round((performance.now() - readyStarted) * 10) / 10
    if (this.child === null) throw new Error(`画图服务退出：${this.stderr || '启动失败'}；设置 BREASEEK_PYTHON 或安装依赖`)
    const id = randomUUID().replace(/-/g, '').slice(0, 10)
    const output = join(this.directory, `chart-${id}.png`)
    const value = await new Promise((resolveResult, reject) => {
      const timer = setTimeout(() => { this.stop(); reject(new Error('画图超时')) }, this.timeoutMs)
      this.pending.set(id, { resolve: resolveResult, reject, timer })
      this.child!.stdin.write(JSON.stringify({ id, spec, output }) + '\n')
    })
    return { value, readyMs, readyInfo }
  }
  draw(input: any): Promise<any> {
    const spec = normalizeChart(input)
    const run = async () => {
      const started = performance.now()
      clearTimeout(this.idle)
      try {
        let result: any
        let ready: any = null
        let readyMs = 0
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const answer = await this.request(spec)
            result = answer.value; ready = answer.readyInfo; readyMs = answer.readyMs
            break
          } catch (e) { if (attempt === 2 || this.closed) throw e }
        }
        if (result.error) throw new Error(result.error)
        const completed = performance.now()
        const path = result.path
        if (resolve(path) !== resolve(this.directory, `chart-${result.id}.png`)) throw new Error('invalid output path')
        if (!readFileSync(path).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('invalid PNG')
        const timings: Record<string, number> = {
          ready_ms: readyMs,
          request_ms: Math.round((completed - started - readyMs) * 10) / 10,
          python_render_ms: Number(result.elapsed_ms) || 0,
          total_ms: Math.round((completed - started) * 10) / 10,
        }
        if (ready !== null && typeof ready.boot_ms === 'number') timings.python_boot_ms = ready.boot_ms
        if (ready !== null && typeof ready.import_ms === 'number') timings.python_import_ms = ready.import_ms
        if (ready !== null && typeof ready.warmup_ms === 'number') timings.python_warmup_ms = ready.warmup_ms
        if (ready !== null && typeof ready.spawn_to_ready_ms === 'number') timings.spawn_to_ready_ms = ready.spawn_to_ready_ms
        const phases = result.phases
        if (phases && typeof phases === 'object') {
          if (typeof phases.setup_ms === 'number') timings.python_setup_ms = phases.setup_ms
          if (typeof phases.draw_ms === 'number') timings.python_draw_ms = phases.draw_ms
          if (typeof phases.save_ms === 'number') timings.python_save_ms = phases.save_ms
        }
        return { ...result, total_ms: timings.total_ms, timings, bytes: statSync(path).size, markdown: figureMarkdown(spec.title, path) }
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
    this.readyResolve?.(null)
    this.ready = null; this.readyResolve = null; this.readyInfo = null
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

/** Phase timings kept on the tool result, for diagnosing the first-render wait. */
const TIMING_KEYS = ['ready_ms', 'request_ms', 'python_render_ms', 'total_ms', 'save_ms', 'draw_total_ms',
  'python_boot_ms', 'python_import_ms', 'python_warmup_ms', 'spawn_to_ready_ms', 'python_setup_ms', 'python_draw_ms', 'python_save_ms']
const TIMINGS_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: Object.fromEntries(TIMING_KEYS.map((key) => [key, { type: 'number' }])),
}

export const PUBLISH_CHART_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {},
}

/** Model-facing result of draw_chart / revise_chart / publish_chart. */
const PUBLISHED_CHART_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    chart_id: { type: 'string' },
    image: PUBLISHED_IMAGE_SCHEMA,
    draft_id: { type: 'string' },
    revision: { type: 'integer' },
    targets: { type: 'array', items: { type: 'string' } },
    reused: { type: 'boolean' },
    timings: TIMINGS_SCHEMA,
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

/** One-line description of the editable targets, bounded for the model. */
function targetHint(targets: string[] | undefined): string {
  if (!Array.isArray(targets) || targets.length === 0) return ''
  const shown = targets.slice(0, 16)
  return `可修订目标：${shown.join('、')}${targets.length > shown.length ? ` 等（共 ${targets.length} 个）` : ''}。`
}

const DRAFT_RENDER_TEXT = '待审图已生成（草稿 {id}，版本 {rev}）。{targets}请直接查看这张图：满意就调用 publish_chart（不传参数）发布；只想改标题/文本/字号/节点或分组顺序/间距/换行/图例时，用 revise_chart 传回 draft_id 与 base_revision，不要整张重画；结构不合适再重新调用 draw_chart 重画。如果判断图错了或不适合当前段落，必须立即修正或重画，不能只写文字结束。发布后图片以附件形式贴在 publish_chart 的调用位置；不要写图片路径或 Markdown 图片行——本地文件名在对话里无法解析，用户只会看到「图片无法预览」。'

function draftRenderText(value: any): string {
  return DRAFT_RENDER_TEXT
    .replace('{id}', String(value?.draft_id ?? ''))
    .replace('{rev}', String(value?.revision ?? 1))
    .replace('{targets}', targetHint(value?.targets))
}

const REVISED_RENDER_TEXT = '修订已生效（草稿 {id}，版本 {rev}）。请直接查看这张修订后的图：满意就调用 publish_chart；还要改就继续用 revise_chart（必须带新的 base_revision）或整体重画。图片仍以附件形式贴在 publish_chart 的调用位置，不要写路径或 Markdown 图片行。'
const REUSED_RENDER_TEXT = '没有检测到实际改动，仍复用当前草稿（{id}，版本 {rev}），未重新渲染。需要改动时请改文本、目标 id、字号或顺序；确认可用后调用 publish_chart。'

function revisedRenderText(value: any): string {
  const template = value?.reused === true ? REUSED_RENDER_TEXT : REVISED_RENDER_TEXT
  return template
    .replace('{id}', String(value?.draft_id ?? ''))
    .replace('{rev}', String(value?.revision ?? 1))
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

/** Model-facing description of the restricted revision tool. */
export const REVISE_CHART_TOOL_DESCRIPTION = '只修改当前这张尚未发布的草稿（draw_chart 或 svg_figure 返回过 draft_id 与 revision）。传回 draft_id、base_revision 和 changes；支持标题、文本、字号、移动节点或分组、间距、换行、图例等受限操作。结构化图按稳定 id 修改规格后由程序重新布局，SVG 只允许对带 id 的元素改文本、字号和整体位移；不接受任意脚本、文件、坐标或源码替换。修改先落在副本上，成功才递增版本并返回新图；失败保留原稿并列出失败项。已发布、跨会话/跨回合和旧版本都会拒绝。没有任何改动时会提示复用当前草稿。'

function changeList(args: any): unknown[] {
  return Array.isArray(args?.changes) ? args.changes : []
}

function elapsed(started: number): number {
  return Math.round((performance.now() - started) * 10) / 10
}

export function registerChartTool(
  ctx: any,
  worker = new ChartWorker(),
  drafts = new VisualDraftStore(),
  options: { warmOnGuide?: boolean } = {},
): ChartWorker {
  worker.onStart = () => ctx.logger?.info?.('画图服务启动中')
  try {
    ctx.tools.register({
      name: 'draw_chart_guide',
      description: CHART_GUIDE_TOOL_DESCRIPTION,
      parameters: { type: 'object', properties: { type: { type: 'string', enum: CHART_TYPES, description: 'Optional: return this chart type\'s exact data schema.' } }, additionalProperties: false },
      output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
      execute: async (args: any, exec: any) => {
        // The guide call is the earliest reliable "a chart is coming" signal.
        // Warm the Python worker now so process start and font preparation
        // overlap the model generating parameters instead of adding to the wait.
        if (options.warmOnGuide !== false) worker.prepare()
        return chartGuideText(args?.type, exec?.agent)
      },
    })
  } catch (error) {
    ctx.logger?.warn?.(`draw_chart_guide 注册失败：${String((error as Error)?.message ?? error)}`)
  }
  ctx.tools.register({ name: 'draw_chart', description: CHART_TOOL_DESCRIPTION, parameters: CHART_PARAMETERS,
    output: {
      schema: PUBLISHED_CHART_SCHEMA,
      render: (_args: unknown, value: any) => [
        { type: 'text', text: draftRenderText(value) },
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
      try {
        const started = performance.now()
        const r = await worker.draw(spec)
        const attachStarted = performance.now()
        const value = toolChartValue(await publishChartValue(worker.directory, r.id, ctx.get?.('attachments')))
        const source: VisualSource = { kind: 'chart', spec, title: spec.title, name: spec.name, directory: worker.directory }
        const timings = { ...(r.timings ?? {}), save_ms: elapsed(attachStarted), draw_total_ms: elapsed(started) }
        value.timings = timings
        ctx.logger?.info?.(`画图计时 ${spec.type}: 就绪 ${timings.ready_ms ?? '?'}ms（进程/导入 ${timings.python_import_ms ?? '?'}ms，字体 ${timings.python_warmup_ms ?? '?'}ms），渲染 ${timings.python_render_ms ?? '?'}ms，附件 ${timings.save_ms}ms，总计 ${timings.draw_total_ms}ms`)
        const record = drafts.begin(exec, source, value, chartTargets(spec))
        return record.value
      } catch (e) { throw new Error(`draw_chart 拒绝这张图：${(e as Error).message}`) }
    },
  })
  ctx.tools.register({
    name: 'revise_chart',
    description: REVISE_CHART_TOOL_DESCRIPTION,
    parameters: REVISE_CHART_PARAMETERS,
    output: {
      schema: PUBLISHED_CHART_SCHEMA,
      render: (_args: unknown, value: any) => [
        { type: 'text', text: revisedRenderText(value) },
        ...value.image === undefined ? [] : [{ type: 'image', attachment: value.image }],
      ],
    },
    execute: async (args: any, exec: any) => {
      try {
        const record = drafts.current(exec)
        if (record === undefined) {
          // Let the store produce its precise "published / no draft" error.
          await drafts.revise(exec, args ?? {}, async () => { throw new Error('no draft') })
          throw new Error('没有可修订的未发布草稿')
        }
        if (record.source.kind === 'svg') {
          const settled = await drafts.revise(exec, args ?? {}, async (current) => {
            const applied = applySvgChanges(current.source.svg ?? '', changeList(args))
            if (!applied.changed) return { source: current.source, value: current.value, targets: current.targets, changed: false }
            const directory = current.source.directory ?? join(process.cwd(), '_logs', 'diagrams')
            const rendered = await reviseFigureSource(directory, current.source, applied.svg, ctx.get?.('attachments'))
            return {
              source: { ...current.source, svg: applied.svg },
              value: rendered,
              targets: applied.targets,
              changed: true,
            }
          })
          return settled.value
        }
        const settled = await drafts.revise(exec, args ?? {}, async (current) => {
          const applied = applyChartChanges(current.source.spec, changeList(args))
          if (!applied.changed) return { source: current.source, value: current.value, targets: current.targets, changed: false }
          const started = performance.now()
          const r = await worker.draw(applied.spec)
          const attachStarted = performance.now()
          const value = toolChartValue(await publishChartValue(worker.directory, r.id, ctx.get?.('attachments')))
          value.timings = { ...(r.timings ?? {}), save_ms: elapsed(attachStarted), draw_total_ms: elapsed(started) }
          return {
            source: { ...current.source, spec: applied.spec, title: applied.spec.title },
            value,
            targets: applied.targets,
            changed: true,
          }
        })
        return settled.value
      } catch (e) {
        throw new Error(`revise_chart 拒绝这次修订：${(e as Error).message}`)
      }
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
    execute: async (_args: any, exec: any) => drafts.publish(exec),
  })
  ctx.on('dispose', () => { drafts.clear(); worker.close() })
  return worker
}
