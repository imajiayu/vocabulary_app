/**
 * 图片工具 — 两条互相独立的压缩链路
 *
 * 1. `fetchImageAsDataUri`：把远程图片转成可直接塞进 LLM 多模态消息的 data URI。
 *    为什么必须压缩而不是直接 base64 原图：
 *    - 原图 base64 后膨胀约 33%，一张 800KB 的手机截图就可能在网关层 413，请求根本到不了后端。
 *      生产 nginx 的 client_max_body_size 不在版本控制里、无法从代码确认，因此按保守的
 *      1MB 默认值设预算（见 MAX_DATA_URI_BYTES）。
 *    - 1600px 长边对雅思图表的数字/图例识别绰绰有余（实测 420px 的柱状图模型已能读全数值）。
 *
 * 2. `compressImageFile`：上传前压缩题目图片本身。题目图表常驻在右侧面板的「图表」tab
 *    （见 PromptFigure.vue），打开题目就必然下载一次，手机直拍的原图动辄 2-8MB。
 *
 * 两者参数不通用：给模型的那份为识别精度做了取舍且有严格字节预算，展示用的这份要保画质。
 */

import { logger } from '@/shared/utils/logger'

const log = logger.create('image')

/**
 * data URI 字节预算。剩下的 ~300KB 留给 system prompt（含 rubric）与作文正文，
 * 保证整个请求体不撞上网关的 1MB 上限。
 */
const MAX_DATA_URI_BYTES = 700 * 1024

/**
 * 逐级降质参数 `[长边 px, JPEG 质量]`。
 * 干净渲染的图表首档就能过；手机翻拍的印刷件噪点多、编码后偏大，逐级退让。
 */
const ENCODE_STEPS: ReadonlyArray<readonly [number, number]> = [
  [1600, 0.85],
  [1600, 0.7],
  [1200, 0.7],
  [900, 0.6],
]

/** url → data URI 内存缓存：同一道题目会被多个 AI 调用复用，避免重复下载与编码 */
const cache = new Map<string, string>()

/** 缓存条目上限，超出时淘汰最旧 50%（对齐 utils/audio/audioCache.ts 的惯例） */
const MAX_CACHE_ENTRIES = 12

/**
 * 压缩后仍超出字节预算。
 * 与"下载失败"分成两类，调用方才能给出准确的降级提示（图太大 vs 图没拿到）。
 */
export class ImageTooLargeError extends Error {
  constructor(bytes: number) {
    super(
      `图片压缩后仍有 ${Math.round(bytes / 1024)}KB，` +
      `超出 ${Math.round(MAX_DATA_URI_BYTES / 1024)}KB 预算`
    )
    this.name = 'ImageTooLargeError'
  }
}

function scaledSize(width: number, height: number, maxEdge: number): { w: number; h: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return { w: Math.round(width * scale), h: Math.round(height * scale) }
}

/** 按长边缩放绘制到一块新画布（白底）；同一块画布可反复以不同质量编码 */
function drawScaled(bitmap: ImageBitmap, maxEdge: number): HTMLCanvasElement {
  const { w, h } = scaledSize(bitmap.width, bitmap.height, maxEdge)

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h

  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建 canvas 绘图上下文')

  // PNG 的透明背景转 JPEG 会填黑，图表线条会糊成一片 —— 先铺白底。
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bitmap, 0, 0, w, h)

  return canvas
}

/**
 * 逐级降质直到落进字节预算；所有档位都超标就抛 ImageTooLargeError。
 * 强行发出去只会在网关层 413，白费一整轮 prompt 的 token —— 不如让调用方直接走纯文本。
 */
function encodeWithinBudget(bitmap: ImageBitmap): string {
  let smallest = ''
  let canvas: HTMLCanvasElement | null = null
  let drawnEdge = -1

  for (const [maxEdge, quality] of ENCODE_STEPS) {
    // 相邻档位常只降质量、不改长边（见 ENCODE_STEPS 前两档），此时复用上一档画好的画布：
    // 重绘要另分配一整块 backing store（手机 4000×3000 原图缩到 1600px 约 7.7MB），白扔一次不值当。
    if (!canvas || drawnEdge !== maxEdge) {
      canvas = drawScaled(bitmap, maxEdge)
      drawnEdge = maxEdge
    }

    const dataUri = canvas.toDataURL('image/jpeg', quality)
    if (dataUri.length <= MAX_DATA_URI_BYTES) {
      log.log(
        `图片已压缩: ${bitmap.width}×${bitmap.height} → ${maxEdge}px q${quality}, ` +
        `${Math.round(dataUri.length / 1024)}KB`
      )
      return dataUri
    }
    if (!smallest || dataUri.length < smallest.length) smallest = dataUri
  }
  throw new ImageTooLargeError(smallest.length)
}

/** 超出条目上限时淘汰最旧 50%（Map 的迭代顺序即插入顺序） */
function evictIfNeeded(): void {
  if (cache.size < MAX_CACHE_ENTRIES) return
  const stale = Array.from(cache.keys()).slice(0, Math.floor(MAX_CACHE_ENTRIES / 2))
  for (const key of stale) cache.delete(key)
}

/**
 * 下载图片并压缩成 data URI（`data:image/jpeg;base64,...`）
 *
 * 失败时抛错，由调用方决定降级策略。
 */
export async function fetchImageAsDataUri(url: string): Promise<string> {
  const cached = cache.get(url)
  if (cached) return cached

  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`图片下载失败: HTTP ${response.status}`)
  }

  const blob = await response.blob()
  const bitmap = await createImageBitmap(blob)
  try {
    const dataUri = encodeWithinBudget(bitmap)
    evictIfNeeded()
    cache.set(url, dataUri)
    return dataUri
  } finally {
    bitmap.close()
  }
}

/** 清空缓存（题目图片被替换或删除后调用，见 shared/api/writing.ts 的 deleteImage） */
export function clearImageCache(url?: string): void {
  if (url) cache.delete(url)
  else cache.clear()
}

/* ── 上传前压缩（展示用，与上面发给模型的那份互不相干） ── */

/** 展示用长边。2000px 在 4K 屏放大查看图表细节仍然清晰，再大纯属浪费带宽 */
const UPLOAD_MAX_EDGE = 2000
const UPLOAD_QUALITY = 0.85
/** 小于这个体积的原样上传：省下的字节抵不上重编码的画质损失 */
const UPLOAD_SKIP_BYTES = 500 * 1024

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/** foo.png → foo.jpg（重编码成 JPEG 后扩展名必须跟着变，否则 Storage 的 contentType 对不上） */
function toJpegName(name: string): string {
  return name.replace(/\.[^.]+$/, '') + '.jpg'
}

/**
 * 压缩待上传的题目图片：长边裁到 2000px、JPEG q0.85。
 *
 * 压不动或压不小就返回原文件 —— 上传是主线流程，不能因为压缩失败而失败。
 */
export async function compressImageFile(file: File): Promise<File> {
  // GIF 走 canvas 会只剩第一帧，SVG 会被栅格化，都不碰
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return file
  if (file.size <= UPLOAD_SKIP_BYTES) return file

  try {
    const bitmap = await createImageBitmap(file)
    try {
      const canvas = drawScaled(bitmap, UPLOAD_MAX_EDGE)
      const blob = await canvasToBlob(canvas, UPLOAD_QUALITY)
      // 已经是高压缩率的 JPEG/WebP 时，重编码可能反而变大
      if (!blob || blob.size >= file.size) {
        log.log(`图片压缩无收益，按原图上传: ${Math.round(file.size / 1024)}KB`)
        return file
      }
      log.log(
        `上传图片已压缩: ${bitmap.width}×${bitmap.height} ${Math.round(file.size / 1024)}KB → ` +
        `${canvas.width}×${canvas.height} ${Math.round(blob.size / 1024)}KB`
      )
      return new File([blob], toJpegName(file.name), { type: 'image/jpeg' })
    } finally {
      bitmap.close()
    }
  } catch (err) {
    log.warn('图片压缩失败，改用原图上传:', err)
    return file
  }
}
