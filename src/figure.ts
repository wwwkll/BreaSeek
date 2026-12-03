/**
 * Turn a model-authored SVG into a PNG and deliver it through the same review
 * pipeline as draw_chart.
 *
 * The PNG is persisted by the attachment service and returned as an image
 * content block; the SVG stays beside it as the editable source. The model
 * never handles local paths, chart ids or Markdown image lines. `publish_chart`
 * later publishes the last reviewed figure from the shared draft store.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { VisualDraftStore, guideSeen, gateable } from './visual-draft.ts'

/** Result of one figure save. */
export interface FigureSave {
  /** Stable figure id derived from the PNG stem. */
  id: string
  /** Absolute POSIX-style path of the written file. */
  path: string
  /** Number of bytes written. */
  bytes: number
  /** The markdown line for callers that still need a textual reference. */
  markdown: string
}

/** What the tool rejects before anything is written. */
export class FigureError extends Error {}

const MAX_BYTES = 900_000
const MAX_WIDTH = 2000
const MAX_HEIGHT = 2000

/** Strip a BOM, surrounding whitespace and an accidental markdown fence. */
export function normalizeSvg(input: unknown): string {
  let text = typeof input === 'string' ? input : ''
  text = text.replace(/^\uFEFF/u, '').trim()
  const fenced = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/u.exec(text)
  if (fenced !== null) text = fenced[1].trim()
  return text
}

/** Reject an SVG the chat could not render safely or legibly. */
export function checkSvg(input: unknown): { svg: string; width: number; height: number } {
  const svg = normalizeSvg(input)
  if (svg === '') throw new FigureError('svg is empty')
  if (Buffer.byteLength(svg, 'utf8') > MAX_BYTES) throw new FigureError('svg exceeds 900 KB')
  if (!/^<svg[\s>]/u.test(svg)) throw new FigureError('svg must start with <svg')
  if (!/<\/svg>\s*$/u.test(svg)) throw new FigureError('svg must end with </svg>')
  if (!/xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/u.test(svg)) {
    throw new FigureError('svg needs xmlns="http://www.w3.org/2000/svg"')
  }
  // A script or foreignObject would be dropped by the renderer anyway; failing
  // here keeps the failure visible instead of delivering a half-empty figure.
  if (/<script[\s>]/iu.test(svg)) throw new FigureError('svg must not contain <script>')
  if (/<foreignObject[\s>]/iu.test(svg)) throw new FigureError('svg must not contain <foreignObject>')
  if (/javascript:/iu.test(svg)) throw new FigureError('svg must not contain javascript: urls')

  const viewBox = /viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/iu.exec(svg)
  if (viewBox === null) throw new FigureError('svg needs a viewBox="0 0 W H"')
  const width = Number(viewBox[3])
  const height = Number(viewBox[4])
  if (!(width > 0) || !(height > 0)) throw new FigureError('viewBox width and height must be positive')
  if (width > MAX_WIDTH || height > MAX_HEIGHT) {
    throw new FigureError(`viewBox is too large; keep it within ${MAX_WIDTH}x${MAX_HEIGHT}`)
  }
  return { svg, width, height }
}

/** Turn a title into a filesystem-safe slug. */
export function slugOf(name: unknown, now = Date.now()): string {
  const raw = typeof name === 'string' ? name.trim() : ''
  const slug = raw.toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48)
  return slug === '' ? `figure-${now.toString(36)}` : `${slug}-${now.toString(36)}`
}

/** The chat-facing line for one written figure. */
export function figureMarkdown(title: unknown, path: string): string {
  const label = (typeof title === 'string' ? title.trim() : '').replace(/[[\]\n\r]/gu, ' ')
  return `![${label === '' ? 'figure' : label}](${path.replace(/\\/gu, '/')})`
}

/**
 * Write one figure, convert it to PNG and describe how to show it.
 * @param directory - absolute output directory, created when missing.
 * @param name - caller-supplied figure name, slugged into the file name.
 * @param svgInput - the model-authored SVG.
 * @param title - alt text shown in the chat.
 * @param now - clock, injectable for tests.
 * @returns the written PNG path, its size and the markdown line.
 */
export function saveFigure(
  directory: string,
  name: unknown,
  svgInput: unknown,
  title: unknown,
  now = Date.now(),
): FigureSave {
  if (typeof directory !== 'string' || directory.trim() === '' || !isAbsolute(directory)) {
    throw new FigureError('an absolute output directory is required')
  }
  const { svg, width, height } = checkSvg(svgInput)
  mkdirSync(directory, { recursive: true })
  const stem = join(directory, slugOf(name, now))
  const source = `${stem}.svg`
  const path = `${stem}.png`
  writeFileSync(source, svg, 'utf8')
  measureTextOverlaps(source, width, height)
  rasterize(source, path, width, height)
  const bytes = statSync(path).size
  return { id: basename(path, '.png'), path: path.replace(/\\/gu, '/'), bytes, markdown: figureMarkdown(title, path) }
}

/**
 * A chat message only renders raster images, so the PNG is what the user sees
 * and the SVG is kept beside it as the editable source. The conversion runs in
 * a headless browser that is started and stopped per figure: nothing is left
 * running, no window opens, and no preview tab is involved.
 */
export function rasterize(source: string, target: string, width: number, height: number, timeoutMs = 60_000): void {
  const browser = browserPath()

  // Chromium accepts absolute Windows paths here, but percent-encoding keeps a
  // path with spaces or non-ASCII characters intact on every platform.
  const url = pathToFileURL(source).href
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--window-size=${Math.ceil(width)},${Math.ceil(height)}`,
    `--screenshot=${target}`,
    url,
  ]
  if (browser === null) throw new FigureError(RASTERIZER_MISSING)
  const result = spawnSync(browser, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true })
  if (result.error !== undefined) throw new FigureError(`rasterizer failed: ${result.error.message}`)
  if (!existsSync(target)) {
    const detail = String(result.stderr ?? '').trim().split('\n').slice(-1)[0] ?? ''
    throw new FigureError(`rasterizer wrote no image${detail === '' ? '' : `: ${detail}`}`)
  }
}

/**
 * Measurement pass over the rendered DOM: pairwise intersections of visible
 * SVG <text> boxes. The model never gets exact extents right, so a figure with
 * overlapping text is rejected with coordinates instead of being delivered.
 * Text-vs-text only — text over graphics is normal labeling.
 */
export function measureTextOverlaps(source: string, width: number, height: number, timeoutMs = 60_000): void {
  const browser = browserPath()
  if (browser === null) return
  const htmlPath = `${source}.measure.html`
  const url = pathToFileURL(htmlPath).href
  const payload = String.raw`<pre id="figure-overlap-result"></pre><script>
document.fonts.ready.then(() => {
  const texts = [...document.querySelectorAll('svg text')].filter(t => {
    const s = getComputedStyle(t);
    return t.textContent.trim() && s.visibility !== 'hidden' && s.display !== 'none';
  });
  const boxes = texts.map(t => ({ text: t.textContent.trim(), r: t.getBoundingClientRect() }));
  const overlaps = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i].r, b = boxes[j].r;
    const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (dx > 2 && dy > 2) overlaps.push({
      a: boxes[i].text, b: boxes[j].text,
      aBox: [a.left, a.top, a.width, a.height].map(v => Math.round(v)),
      bBox: [b.left, b.top, b.width, b.height].map(v => Math.round(v)),
      dx: Math.round(dx), dy: Math.round(dy)
    });
  }
  document.getElementById('figure-overlap-result').textContent =
    btoa(unescape(encodeURIComponent(JSON.stringify({ overlaps }))));
});
</script>`
  try {
    writeFileSync(htmlPath, `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}</style></head><body>${readFileSync(source, 'utf8')}${payload}</body></html>`, 'utf8')
    const result = spawnSync(browser, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--virtual-time-budget=4000',
      `--window-size=${Math.ceil(width)},${Math.ceil(height)}`,
      '--dump-dom',
      url,
    ], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true })
    if (result.error !== undefined) throw new FigureError(`measurement pass failed: ${result.error.message}`)
    const match = /<pre id="figure-overlap-result">([^<]*)<\/pre>/.exec(String(result.stdout ?? ''))
    if (match === null || match[1] === '') throw new FigureError('measurement pass returned no result')
    const { overlaps } = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8')) as {
      overlaps: Array<{ a: string; b: string; aBox: number[]; bBox: number[]; dx: number; dy: number }>
    }
    if (overlaps.length > 0) {
      throw new FigureError(`检测到 ${overlaps.length} 处文字重叠，拒绝这张图：` + overlaps.map(o =>
        `「${o.a.slice(0, 18)}」(x=${o.aBox[0]},y=${o.aBox[1]}) 与 「${o.b.slice(0, 18)}」(x=${o.bBox[0]},y=${o.bBox[1]}) 重叠 ${o.dx}×${o.dy}px`).join('；'))
    }
  } finally {
    try { unlinkSync(htmlPath) } catch { /* best effort cleanup */ }
  }
}

/** The Chromium build used for rasterizing, or `null` when this machine has none. */export function browserPath(): string | null {
  const candidates = [
    process.env.DSH_RASTERIZER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/microsoft-edge',
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate !== '' && existsSync(candidate)) return candidate
  }
  return null
}

const RASTERIZER_MISSING = 'no Chromium-based browser found for PNG conversion; set DSH_RASTERIZER to an Edge or Chrome executable'

/** Model-facing description: selection + mandatory first-use guide. */
export const FIGURE_TOOL_DESCRIPTION = 'Deliver a qualitative schematic that draw_chart cannot express: mechanism diagrams, spatial forms, conceptual relationships and other free-form qualitative visuals. Use draw_chart for statistics, maps, flowcharts, architecture, states and sequences; never hand-write their coordinates or data graphics. '
  + 'Before the first svg_figure call in a session, call svg_figure_guide for the SVG contract and visual rules. '
  + 'The tool returns the rendered image for review; the review and publish flow is identical to draw_chart: publish_chart() to publish, or call svg_figure again to redraw. Do not paste SVG source, paths or Markdown image lines into the answer.'

/** Detailed SVG figure guide, loaded on demand like draw_chart_guide. */
export const SVG_FIGURE_GUIDE = `# 自由示意图指南

## 1. 什么时候用

先判断图形能否比文字更快讲清关系。以下情况优先考虑 svg_figure：

- draw_chart 无法表达的定性机制、反馈回路、空间形态或工作原理。
- 概念之间的非标准关系、层级、边界、包含与相互作用。
- 需要自由布局、标注、箭头、分区或示意的认知结构。
- 一张综合示意图比多个标准图表更能表达整体判断。

不要用 svg_figure 重复 draw_chart 已经支持的统计图、流程图、架构图、状态图、时序图、甘特图或地图；能用 draw_chart 时优先 draw_chart。

## 2. SVG 契约

- 提供完整 \`<svg>...</svg>\` 文档，必须带 \`xmlns="http://www.w3.org/2000/svg"\` 和 \`viewBox="0 0 W H"\`。
- 画布不超过 2000×2000；文字要清晰，避免过小、重叠、过长标签或大量交叉连线。
- 禁止 \`<script>\`、\`<foreignObject>\` 和 \`javascript:\` URL；不要引用外部图片或远程字体。
- 用 \`text\`、\`path\`、\`rect\`、\`circle\` 等原生 SVG 元素表达；颜色、箭头和分组要服务于信息关系，不做纯装饰。
- 中英文、字号和标题风格应与当前回答一致；关键结论必须与正文一致，不要为了画面虚构数据或因果。
- 可以传 \`name\`（短英文文件名）和 \`title\`（聊天中的替代文字）。

## 3. 交付与审查

- 工具会把示意图渲染成图片并直接返回给你；先看这张图。
- 满意就调用 \`publish_chart()\`（不传参数）发布；不满意、画错或与正文不一致，就立即重新调用 \`svg_figure\` 重画。
- 不能只写文字放弃，不能写 SVG 源码、绝对路径或 Markdown 图片行代替发布。本地文件名在对话里无法解析，只会显示「图片无法预览」；图片的位置由 publish_chart 的调用时机决定。
- 如果工具拒绝，按错误修正 SVG 后重试；不要无限重试，也不要跳过图形直接交付源码。`

const FIGURE_IMAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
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

const SVG_FIGURE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    chart_id: { type: 'string' },
    image: FIGURE_IMAGE_SCHEMA,
  },
  required: ['chart_id'],
}

/**
 * Register the free-form figure tool and its on-demand guide. It shares the
 * same draft store as draw_chart, so the argument-less publish_chart reviews
 * and publishes either visual with one protocol.
 */
export function registerSvgFigureTool(ctx: any, drafts: VisualDraftStore, directory = join(process.cwd(), '_logs', 'diagrams')): void {
  ctx.tools.register({
    name: 'svg_figure_guide',
    description: '获取自由示意图（svg_figure）的 SVG 契约、适用场景和审查/发布规则。首次使用 svg_figure 前调用。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }] },
    execute: async (_args: unknown, exec: any) => {
      guideSeen(exec?.agent).add('svg:guide')
      return SVG_FIGURE_GUIDE
    },
  })
  ctx.tools.register({
    name: 'svg_figure',
    description: FIGURE_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        svg: { type: 'string', description: 'The complete SVG document you wrote, starting with <svg and ending with </svg>.' },
        name: { type: 'string', description: 'Short English file name, for example m1-m2-data-flow.' },
        title: { type: 'string', description: 'Alt text shown with the image in the chat.' },
      },
      required: ['svg'],
      additionalProperties: false,
    },
    output: {
      schema: SVG_FIGURE_OUTPUT_SCHEMA,
      render: (_args: unknown, value: any) => [
        {
          type: 'text',
          text: '待审示意图已生成。请直接查看这张图：满意就调用 publish_chart（不传参数）发布；不满意就重新调用 svg_figure 重画。如果判断图画错了或不适合当前段落，必须立即重画，不能只写文字结束。发布后图片以附件形式贴在 publish_chart 的调用位置；不要写 SVG 源码、图片路径或 Markdown 图片行——本地文件名在对话里无法解析，用户只会看到「图片无法预览」。',
        },
        ...value.image === undefined ? [] : [{ type: 'image', attachment: value.image }],
      ],
    },
    execute: async (args: { svg?: unknown; name?: unknown; title?: unknown }, exec: any) => {
      if (gateable(exec?.agent) && !guideSeen(exec.agent).has('svg:guide')) {
        throw new Error('尚未取得自由示意图指南，本次调用被拒绝。先调用 svg_figure_guide 获取 SVG 契约、适用场景与审查/发布规则，再调用 svg_figure。')
      }
      drafts.delete(exec)
      try {
        const saved = saveFigure(directory, args?.name, args?.svg, args?.title)
        const attachments = ctx.get?.('attachments')
        if (typeof attachments?.saveImage !== 'function') throw new Error('当前会话没有附件服务，无法把示意图贴进对话')
        const ref = await attachments.saveImage({
          data: readFileSync(saved.path),
          mediaType: 'image/png',
          name: basename(saved.path),
        })
        const value = {
          chart_id: saved.id,
          // Same rule as draw_chart: never expose the on-disk file name to the
          // model; a Markdown line citing it renders as an unresolvable path.
          image: {
            attachmentId: ref.attachmentId,
            mediaType: ref.mediaType,
            bytes: ref.bytes,
            width: ref.width,
            height: ref.height,
          },
        }
        drafts.set(exec, value)
        return value
      } catch (error) {
        throw new Error(`svg_figure 拒绝这张图：${String((error as Error)?.message ?? error)}。修正 SVG 后重新调用；不要跳过画图直接贴源码。`)
      }
    },
  })
}
