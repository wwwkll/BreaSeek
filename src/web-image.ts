/**
 * Fetch images from web pages into the conversation.
 *
 * The model passes URLs found in search results or page sources; each URL is
 * processed independently so one bad link never fails the batch. PNG, JPEG and
 * GIF are attached as-is; SVG and WebP are transcoded to PNG through the same
 * headless Chromium pipeline the SVG figure tool uses. Images are delivered
 * immediately through the attachment service — no review/publish round — and
 * every failure is reported per URL instead of aborting the call.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { browserPath, checkSvg, rasterize } from './figure.ts'

const MAX_URLS = 6
const MAX_BYTES = 10_000_000
const MAX_DIMENSION = 2000
const FETCH_TIMEOUT = 30_000
const RASTER_TIMEOUT = 60_000

/** One processed URL: either an attached image or its individual error. */
export interface WebImageItem {
  url: string
  image?: {
    attachmentId: string
    mediaType: string
    bytes: number
    width?: number
    height?: number
    name?: string
  }
  error?: string
}

/** Reject a URL the tool must not fetch: non-web schemes and intranet hosts. */
export function checkImageUrl(input: unknown): URL {
  if (typeof input !== 'string' || input.trim() === '') throw new Error('url is empty')
  let parsed: URL
  try { parsed = new URL(input.trim()) } catch { throw new Error('url is not a valid absolute URL') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('only http/https URLs are supported')
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')
    || host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '0.0.0.0') {
    throw new Error('intranet addresses are not allowed')
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  if (ipv4 !== null) {
    const a = Number(ipv4[1]); const b = Number(ipv4[2])
    if (a === 0 || a === 10 || a === 127 || (a === 192 && b === 168) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)) throw new Error('intranet addresses are not allowed')
  }
  return parsed
}

export type ImageKind = 'png' | 'jpeg' | 'gif' | 'webp' | 'svg' | 'other'

/** Detect the image kind from magic bytes; 'other' is rejected per item. */
export function sniffKind(buffer: Buffer): ImageKind {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg'
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif'
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp'
  const head = buffer.subarray(0, 512).toString('utf8').replace(/^\uFEFF/u, '').trimStart().toLowerCase()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg'
  return 'other'
}

/** WebP canvas size from the VP8X/VP8/VP8L chunk headers, for the screenshot window. */
export function webpSize(buffer: Buffer): { width: number; height: number } {
  if (buffer.length < 30) throw new Error('webp file is too small to read dimensions')
  const fourcc = buffer.toString('ascii', 12, 16)
  if (fourcc === 'VP8X') return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) }
  if (fourcc === 'VP8 ') return { width: 1 + (buffer.readUInt16LE(26) & 0x3fff), height: 1 + (buffer.readUInt16LE(28) & 0x3fff) }
  if (fourcc === 'VP8L') {
    const bits = buffer.readUInt32LE(21)
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
  }
  throw new Error('unsupported webp bitstream')
}

async function download(parsed: URL): Promise<Buffer> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT)
  try {
    const response = await fetch(parsed.href, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; BreaSeek web_image)' },
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}${response.statusText === '' ? '' : ` ${response.statusText}`}`)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_BYTES) throw new Error('image exceeds 10 MB')
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length === 0) throw new Error('empty response body')
    if (buffer.length > MAX_BYTES) throw new Error('image exceeds 10 MB')
    return buffer
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(/abort/iu.test(message) ? 'download timed out (30s)' : message)
  } finally {
    clearTimeout(timer)
  }
}

/** File-system-safe base name derived from the URL path. */
export function nameOf(url: string, fallbackIndex: number): string {
  try {
    const raw = decodeURIComponent(basename(new URL(url).pathname)).toLowerCase()
      .replace(/\.[a-z0-9]{1,5}$/u, '').replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40)
    return raw === '' ? `web-image-${fallbackIndex}` : `${raw}-${fallbackIndex}`
  } catch {
    return `web-image-${fallbackIndex}`
  }
}

/** Screenshot one non-SVG image file at its natural size through headless Chromium. */
function screenshotImage(directory: string, fileBase: string, sourceExt: string, data: Buffer, width: number, height: number): Buffer {
  const source = join(directory, `${fileBase}${sourceExt}`)
  writeFileSync(source, data)
  // Oversized images are scaled down to fit the rasterizer window instead of
  // being cropped by it.
  const scale = Math.min(1, MAX_DIMENSION / width, MAX_DIMENSION / height)
  const shownWidth = Math.max(1, Math.round(width * scale))
  const shownHeight = Math.max(1, Math.round(height * scale))
  const html = join(directory, `${fileBase}.html`)
  writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}</style></head>`
    + `<body><img src="${pathToFileURL(source).href}" style="display:block;width:${shownWidth}px;height:${shownHeight >= height * scale ? 'auto' : `${shownHeight}px`}"></body></html>`, 'utf8')
  const target = join(directory, `${fileBase}.png`)
  rasterize(html, target, shownWidth, shownHeight, RASTER_TIMEOUT)
  return readFileSync(target)
}

interface AttachedImage {
  attachmentId: string
  mediaType: string
  bytes: number
  width?: number
  height?: number
  name?: string
}

/** Fetch one URL and hand the image to the session's attachment service. */
export async function fetchAndAttach(urlInput: string, index: number, attachments: any): Promise<AttachedImage> {
  const parsed = checkImageUrl(urlInput)
  const data = await download(parsed)
  const kind = sniffKind(data)
  if (kind === 'other') throw new Error('unsupported image format (only PNG/JPEG/GIF/WebP/SVG are supported)')
  let payload = { data, mediaType: '' as string, width: undefined as number | undefined, height: undefined as number | undefined }
  if (kind === 'png') payload.mediaType = 'image/png'
  else if (kind === 'jpeg') payload.mediaType = 'image/jpeg'
  else if (kind === 'gif') payload.mediaType = 'image/gif'
  else {
    if (browserPath() === null) throw new Error('no Chromium-based browser found for PNG conversion; set DSH_RASTERIZER to an Edge or Chrome executable')
    const work = mkdtempSync(join(tmpdir(), 'web-image-'))
    try {
      const fileBase = nameOf(urlInput, index)
      if (kind === 'svg') {
        const { svg, width, height } = checkSvg(data.toString('utf8'))
        const source = join(work, `${fileBase}.svg`)
        writeFileSync(source, svg, 'utf8')
        const target = join(work, `${fileBase}.png`)
        rasterize(source, target, width, height, RASTER_TIMEOUT)
        payload = { data: readFileSync(target), mediaType: 'image/png', width, height }
      } else {
        const size = webpSize(data)
        payload = { data: screenshotImage(work, fileBase, '.webp', data, size.width, size.height), mediaType: 'image/png', width: size.width, height: size.height }
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }
  const ref = await attachments.saveImage({
    data: payload.data,
    mediaType: payload.mediaType,
    name: `${nameOf(urlInput, index)}.${payload.mediaType === 'image/png' ? 'png' : payload.mediaType === 'image/jpeg' ? 'jpg' : 'gif'}`,
  })
  return {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    ...(ref.width === undefined ? (payload.width === undefined ? {} : { width: payload.width }) : { width: ref.width }),
    ...(ref.height === undefined ? (payload.height === undefined ? {} : { height: payload.height }) : { height: ref.height }),
    ...(ref.name === undefined ? {} : { name: ref.name }),
  }
}

const WEB_IMAGE_SCHEMA = {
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
  required: ['attachmentId', 'mediaType', 'bytes'],
}

const WEB_IMAGE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    images: { type: 'array', items: objectOf({ url: { type: 'string' }, image: WEB_IMAGE_SCHEMA }, ['url', 'image']) },
    errors: { type: 'array', items: objectOf({ url: { type: 'string' }, error: { type: 'string' } }, ['url', 'error']) },
  },
  required: ['images', 'errors'],
}

function objectOf(properties: any, required: string[]): any {
  return { type: 'object', properties, required, additionalProperties: false }
}

const WEB_IMAGE_TOOL_DESCRIPTION = '取回网页中的图片并直接贴进对话：传入图片的 http(s) 地址（来自 web_search/web_fetch 看到的图片链接），一次可传多张（≤6）。每个 URL 独立处理，单个失败逐条报错、不影响其余。PNG/JPEG/GIF 原样贴出，WebP/SVG 自动转成 PNG。不要传本地路径、网页正文地址或非图片链接。'

const shortUrl = (url: string) => url.length > 120 ? `${url.slice(0, 117)}...` : url

function renderSummary(value: { images: WebImageItem[]; errors: WebImageItem[] }): string {
  const lines = [`已取回 ${value.images.length} 张图片并直接贴进对话，无需 publish_chart；正文引用图片时说明其内容与来源。`]
  if (value.errors.length > 0) {
    lines.push(`以下 ${value.errors.length} 项失败，可换其他来源或跳过：`)
    for (const item of value.errors) lines.push(`- 「${shortUrl(item.url)}」：${item.error}`)
  }
  return lines.join('\n')
}

/**
 * Register the web image tool. Images are published immediately: the tool
 * result carries the attachment blocks, and the model reads the same images to
 * describe them in the answer.
 */
export function registerWebImageTool(ctx: any): void {
  ctx.tools.register({
    name: 'web_image',
    description: WEB_IMAGE_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        urls: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_URLS, description: 'Absolute http(s) URLs of the images, up to 6 per call.' },
      },
      required: ['urls'],
      additionalProperties: false,
    },
    output: {
      schema: WEB_IMAGE_OUTPUT_SCHEMA,
      render: (_args: unknown, value: any) => [
        { type: 'text', text: renderSummary(value) },
        ...value.images.map((item: WebImageItem) => ({ type: 'image', attachment: item.image })),
      ],
    },
    execute: async (args: { urls?: unknown }, exec: any) => {
      const urls = Array.isArray(args?.urls) ? args.urls : []
      if (urls.length === 0 || urls.some(u => typeof u !== 'string' || u.trim() === '')) {
        throw new Error('urls 必须是 1–6 个 http(s) 图片地址组成的数组')
      }
      const attachments = ctx.get?.('attachments')
      if (typeof attachments?.saveImage !== 'function') throw new Error('当前会话没有附件服务，无法把图片贴进对话')
      const items: WebImageItem[] = []
      for (const [index, url] of urls.entries()) {
        try {
          items.push({ url, image: await fetchAndAttach(url, index, attachments) })
        } catch (error) {
          items.push({ url, error: String((error as Error)?.message ?? error) })
        }
      }
      const images = items.filter((item): item is WebImageItem & { image: AttachedImage } => item.image !== undefined)
      const errors = items.filter((item): item is WebImageItem & { error: string } => item.error !== undefined)
      if (images.length === 0) throw new Error(`全部取回失败：\n${errors.map(item => `「${shortUrl(item.url)}」：${item.error}`).join('\n')}`)
      return { images, errors }
    },
  })
}
