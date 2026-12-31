// node:path（POSIX 语义）与哈希算法的纯函数实现

export const sep = '/'
export const delimiter = ':'

export function normalize(p: string): string {
  if (!p) return '.'
  const isAbs = p.startsWith('/')
  const trailing = p.length > 1 && p.endsWith('/')
  const parts: string[] = []
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!isAbs) parts.push('..')
      continue
    }
    parts.push(seg)
  }
  let out = (isAbs ? '/' : '') + parts.join('/')
  if (!out) out = isAbs ? '/' : '.'
  if (trailing && out !== '/') out += '/'
  return out
}

export function isAbsolute(p: string): boolean {
  return p.startsWith('/')
}

export function join(...segments: string[]): string {
  const filtered = segments.filter(seg => seg && seg.length > 0)
  if (filtered.length === 0) return '.'
  return normalize(filtered.join('/'))
}

export function resolve(...segments: string[]): string {
  const cwd = (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.() ?? '/'
  let resolved = ''
  let hitAbsolute = false
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i]
    if (!seg) continue
    resolved = resolved ? `${seg}/${resolved}` : seg
    if (isAbsolute(seg)) { hitAbsolute = true; break }
  }
  if (!hitAbsolute) resolved = resolved ? `${cwd}/${resolved}` : cwd
  const normalized = normalize(resolved)
  return normalized.endsWith('/') && normalized.length > 1 ? normalized.slice(0, -1) : normalized
}

export function relative(from: string, to: string): string {
  const a = resolve(from).split('/').filter(Boolean)
  const b = resolve(to).split('/').filter(Boolean)
  let common = 0
  while (common < a.length && common < b.length && a[common] === b[common]) common += 1
  const ups = a.length - common
  const parts = [...Array(ups).fill('..'), ...b.slice(common)]
  return parts.join('/')
}

export function dirname(p: string): string {
  if (!p) return '.'
  const trimmed = p.length > 1 ? p.replace(/\/+$/, '') : p
  const idx = trimmed.lastIndexOf('/')
  if (idx < 0) return '.'
  if (idx === 0) return '/'
  return trimmed.slice(0, idx)
}

export function basename(p: string, suffix?: string): string {
  const trimmed = p.length > 1 ? p.replace(/\/+$/, '') : p
  const idx = trimmed.lastIndexOf('/')
  let base = idx < 0 ? trimmed : trimmed.slice(idx + 1)
  if (suffix && base.endsWith(suffix)) base = base.slice(0, base.length - suffix.length)
  return base
}

export function extname(p: string): string {
  const base = basename(p)
  const idx = base.lastIndexOf('.')
  if (idx <= 0) return ''
  return base.slice(idx)
}

export function format(parsed: { dir?: string; root?: string; base?: string; name?: string; ext?: string }): string {
  const dir = parsed.dir ?? parsed.root ?? ''
  const base = parsed.base ?? `${parsed.name ?? ''}${parsed.ext ?? ''}`
  return dir ? `${dir.replace(/\/$/, '')}/${base}` : base
}

export function parse(p: string): { root: string; dir: string; base: string; ext: string; name: string } {
  const root = p.startsWith('/') ? '/' : ''
  const dir = dirname(p)
  const base = basename(p)
  const ext = extname(p)
  return { root, dir: dir === '.' && root ? '/' : dir, base, ext, name: base.slice(0, base.length - ext.length) }
}

export function toNamespacedPath(p: string): string {
  return p
}

export const posix = {
  sep, delimiter, normalize, isAbsolute, join, resolve, relative, dirname, basename, extname, format, parse, toNamespacedPath,
}

export const win32 = posix
;(posix as unknown as Record<string, unknown>).posix = posix
;(posix as unknown as Record<string, unknown>).win32 = posix

export default posix
