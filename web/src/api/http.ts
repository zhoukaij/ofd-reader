/**
 * 统一 HTTP 客户端：超时、同源基址、错误分流。
 * 分流规则来自 docs/INTEGRATION_REVISIONS.md 第 6 节，前端据此给不同提示，
 * 而不是把后端 detail 一刀切成「请求失败」。
 */

const BASE: string = import.meta.env.VITE_API_BASE ?? ''
const DEFAULT_TIMEOUT = 90_000

export type ErrorKind =
  | 'bad-request' // 400 参数不合法
  | 'not-found' // 404 任务/轮次不存在
  | 'conflict' // 409 前置未完成 / 重复回滚
  | 'invalid' // 422 空要求、越界
  | 'server' // 5xx
  | 'timeout'
  | 'network'

export class ApiError extends Error {
  readonly kind: ErrorKind
  readonly status: number
  readonly detail: string

  constructor(kind: ErrorKind, status: number, detail: string) {
    super(detail || `HTTP ${status}`)
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.detail = detail
  }

  /** 给用户看的一句话，已按状态码分流 */
  get hint(): string {
    switch (this.kind) {
      case 'bad-request':
        return `参数不合法：${this.detail}`
      case 'not-found':
        return `任务或轮次不存在，可能已被清理：${this.detail}`
      case 'conflict':
        return this.detail || '当前状态不允许此操作（请先完成前置编排，或这一轮已撤销）'
      case 'invalid':
        return this.detail
      case 'timeout':
        return '请求超时：模型这一步耗时较长，稍后可在同一任务上重试（不会重复计费已完成的步骤）'
      case 'network':
        return '连不上后台：确认 8099 服务在运行'
      default:
        return `后台出错（${this.status}）：${this.detail}`
    }
  }

  /** 是否值得用户「看一眼任务列表」 */
  get needsReload(): boolean {
    return this.kind === 'not-found' || this.kind === 'bad-request'
  }
}

function classify(status: number): ErrorKind {
  if (status === 400) return 'bad-request'
  if (status === 404) return 'not-found'
  if (status === 409) return 'conflict'
  if (status === 422) return 'invalid'
  return 'server'
}

function extractDetail(body: unknown): string {
  if (!body) return ''
  if (typeof body === 'string') return body.slice(0, 400)
  if (typeof body === 'object') {
    const o = body as Record<string, unknown>
    const d = o.detail ?? o.message ?? o.error
    if (typeof d === 'string') return d.slice(0, 400)
    // FastAPI 校验错误是数组
    if (Array.isArray(d)) {
      return d
        .slice(0, 3)
        .map((x) => (typeof x === 'object' && x ? String((x as Record<string, unknown>).msg ?? '') : String(x)))
        .join('；')
    }
    if (d) return JSON.stringify(d).slice(0, 400)
  }
  return ''
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  timeout?: number
  signal?: AbortSignal
}

export async function request<T>(path: string, opt: RequestOptions = {}): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), opt.timeout ?? DEFAULT_TIMEOUT)
  const onAbort = (): void => ctrl.abort()
  opt.signal?.addEventListener('abort', onAbort)

  let res: Response
  try {
    res = await fetch(BASE + path, {
      method: opt.method ?? 'GET',
      headers: opt.body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: opt.body === undefined ? undefined : JSON.stringify(opt.body),
      signal: ctrl.signal,
      cache: 'no-store',
    })
  } catch (e) {
    clearTimeout(timer)
    opt.signal?.removeEventListener('abort', onAbort)
    if (opt.signal?.aborted) throw new ApiError('network', 0, '已取消')
    const aborted = (e as Error)?.name === 'AbortError'
    throw new ApiError(aborted ? 'timeout' : 'network', 0, aborted ? '' : (e as Error)?.message ?? '')
  }
  clearTimeout(timer)
  opt.signal?.removeEventListener('abort', onAbort)

  const text = await res.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }

  if (!res.ok) {
    throw new ApiError(classify(res.status), res.status, extractDetail(parsed) || res.statusText)
  }
  return parsed as T
}
