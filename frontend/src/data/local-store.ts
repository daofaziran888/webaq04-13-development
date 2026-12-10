import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'fiber-patrol-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

// 没有浏览器存储时（例如纯 Node 里跑规则）用内存副本兜底。
let memory: Record<string, EntryRow[]> | null = null

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (!hasStorage()) {
    if (memory === null) memory = fallback
    return memory
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

// 每次都从 localStorage 读最新值：多个标签页共用一份数据，
// 不能拿旧快照把别的页刚生成的签收回执或撤回结果覆盖掉。
export function allRows(): Record<string, EntryRow[]> {
  return readStorage()
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  // 只替换本模块，其他模块保留存储里的最新内容。
  const next = { ...readStorage(), [key]: rows }
  if (!hasStorage()) {
    memory = next
    return
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

/** 兼容旧调用：数据不再走模块级缓存，这里只清内存兜底副本。 */
export function dropCache(): void {
  memory = null
}
