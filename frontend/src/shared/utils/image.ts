/**
 * 图片工具 — 把远程图片转成可直接塞进 LLM 多模态消息的 data URI
 *
 * 为什么必须压缩而不是直接 base64 原图：
 * - 原图 base64 后膨胀约 33%，一张 800KB 的手机截图就可能在网关层 413，请求根本到不了后端。
 *   生产 nginx 的 client_max_body_size 不在版本控制里、无法从代码确认，因此按保守的
 *   1MB 默认值设预算（见 MAX_DATA_URI_BYTES）。
 * - 1600px 长边对雅思图表的数字/图例识别绰绰有余（实测 420px 的柱状图模型已能读全数值）。
 *
 * 上传的原图不受影响，这里只处理"发给模型的副本"。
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
