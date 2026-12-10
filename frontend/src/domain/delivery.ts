import type { EntryRow } from '@/data/types'

/**
 * 档案交付待办 / 签收回执的领域规则。
 *
 * 资料归档按区段生成交付待办；巡线交接的接班人先核对实际档案与登记版本，
 * 再签收或进入补材料。回执保存签收当时的档号、材料版本和时间快照，之后
 * 归档员撤回原档或补登替代档，都不会改写历史回执。
 */

export const DELIVERY_MODULE = 'delivery'
export const RECEIPT_MODULE = 'deliveryReceipt'
export const EVENT_MODULE = 'deliveryEvent'

export const DELIVERY_ENTITY = '档案交付待办'
export const RECEIPT_ENTITY = '签收回执'

export const TODO_STATUS = {
  PENDING: '待签收',
  SIGNED: '已签收',
  SUPPLEMENT: '需补材料',
  SUPPLEMENTED: '已补交',
  TRANSFERRED: '已转办',
  CONTINUATION: '待续办',
  CONTINUED: '已续办',
  WITHDRAWN: '已撤回',
} as const

export const RECEIPT_STATE = {
  OPENABLE: '可重开',
  SUPPLEMENT: '待补材料',
  SUPPLEMENTED: '已补交',
  TRANSFERRED: '已转办',
} as const

export const TODO_STATUSES = [
  TODO_STATUS.PENDING,
  TODO_STATUS.SIGNED,
  TODO_STATUS.SUPPLEMENT,
  TODO_STATUS.SUPPLEMENTED,
  TODO_STATUS.TRANSFERRED,
  TODO_STATUS.CONTINUATION,
  TODO_STATUS.CONTINUED,
  TODO_STATUS.WITHDRAWN,
]

export type DeliveryGuardCode =
  | 'ok'
  | 'signed'
  | 'withdrawn'
  | 'replaced'
  | 'version'
  | 'missing'
  | 'state'
  | 'target'

export type DeliveryGuard = {
  ok: boolean
  code: DeliveryGuardCode
  reason: string
}

export type DeliveryVerification = DeliveryGuard & {
  archive?: EntryRow
  registeredVersion: string
  actualVersion: string
  archiveStatus: string
}

export function text(value: unknown): string {
  return String(value ?? '').trim()
}

/** 回执里的材料版本：优先取材料版本，其次沿用生效版本。 */
export function materialVersion(archive?: EntryRow | null): string {
  if (!archive) return 'V1'
  return text(archive['材料版本']) || text(archive['生效版本']) || 'V1'
}

export function isArchiveWithdrawn(archive?: EntryRow | null): boolean {
  return !!archive && text(archive.status) === '已撤回'
}

export function archiveIdentifier(archive: EntryRow): string {
  return text(archive['档案编号']) || `#${archive.id}`
}

/** 同一份档案记录 + 档号 + 材料版本组成登记版本令牌。 */
export function archiveToken(archive: EntryRow): string {
  return `${archive.id}|${archiveIdentifier(archive)}|${materialVersion(archive)}`
}

export function isSignedStatus(status: unknown): boolean {
  const value = text(status)
  return (
    value === TODO_STATUS.SIGNED ||
    value === TODO_STATUS.SUPPLEMENT ||
    value === TODO_STATUS.SUPPLEMENTED ||
    value === TODO_STATUS.TRANSFERRED
  )
}

/** 还能从这份待办继续补交的状态。 */
export function isOpenReceiptStatus(status: unknown): boolean {
  const value = text(status)
  return value === TODO_STATUS.SIGNED || value === TODO_STATUS.SUPPLEMENT
}

/** 交接单上可能登记多个档号，用逗号、顿号、分号或空白分隔。 */
export function splitArchiveNumbers(value: unknown): string[] {
  return text(value)
    .split(/[,，、;；\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function findArchiveForTodo(todo: EntryRow, archives: EntryRow[]): EntryRow | undefined {
  const recordId = text(todo['档案记录ID'])
  if (recordId) {
    const byId = archives.find((row) => String(row.id) === recordId)
    if (byId) return byId
  }
  const code = text(todo['档案编号'])
  if (!code) return undefined
  const matches = archives.filter((row) => text(row['档案编号']) === code)
  return matches.find((row) => !isArchiveWithdrawn(row)) ?? matches[0]
}

export function findArchivesByNumber(archives: EntryRow[], code: string): EntryRow[] {
  return archives.filter((row) => text(row['档案编号']) === code)
}

export function findValidArchiveByNumber(archives: EntryRow[], code: string): EntryRow | undefined {
  return findArchivesByNumber(archives, code).find((row) => !isArchiveWithdrawn(row))
}

/** 核对交接时看到的「实际档案」是否仍是待办登记的那一份、那一版。 */
export function verifyDelivery(todo: EntryRow, archives: EntryRow[]): DeliveryVerification {
  const registeredVersion = text(todo['登记版本']) || 'V1'
  const archive = findArchiveForTodo(todo, archives)
  if (!archive) {
    return {
      ok: false,
      code: 'missing',
      reason: `档案 ${todo['档案编号'] ?? ''} 已不存在，无法核对`,
      registeredVersion,
      actualVersion: '',
      archiveStatus: '不存在',
    }
  }
  const actualVersion = materialVersion(archive)
  const archiveStatus = text(archive.status) || '未知'
  if (isArchiveWithdrawn(archive)) {
    return {
      ok: false,
      code: 'withdrawn',
      reason: `档案 ${archiveIdentifier(archive)} 已被撤回，不能再据此签收`,
      archive,
      registeredVersion,
      actualVersion,
      archiveStatus,
    }
  }
  if (actualVersion !== registeredVersion) {
    return {
      ok: false,
      code: 'version',
      reason: `档案 ${archiveIdentifier(archive)} 的登记版本已从 ${registeredVersion} 变为 ${actualVersion}，请重新核对后生成待办`,
      archive,
      registeredVersion,
      actualVersion,
      archiveStatus,
    }
  }
  return {
    ok: true,
    code: 'ok',
    reason: '实际档案与登记版本一致',
    archive,
    registeredVersion,
    actualVersion,
    archiveStatus,
  }
}

/** 签收前的守卫：只有待签收、档案有效且版本一致时才能生成回执。 */
export function guardSign(todo: EntryRow, archives: EntryRow[]): DeliveryGuard & { archive?: EntryRow } {
  const status = text(todo.status)
  if (isSignedStatus(status)) {
    return { ok: false, code: 'signed', reason: '该交付待办已签收，不会重复生成签收回执' }
  }
  if (status === TODO_STATUS.WITHDRAWN) {
    return { ok: false, code: 'withdrawn', reason: `档号 ${todo['档案编号'] ?? ''} 的交付待办已撤回，不能再签收` }
  }
  if (status === TODO_STATUS.CONTINUATION) {
    return { ok: false, code: 'state', reason: '该待办由档案员按替代档续办，接班人无需再签收' }
  }
  if (status !== TODO_STATUS.PENDING) {
    return { ok: false, code: 'state', reason: `当前待办状态「${status}」不能签收` }
  }
  const verification = verifyDelivery(todo, archives)
  if (!verification.ok) return { ok: false, code: verification.code, reason: verification.reason }
  return { ok: true, code: 'ok', reason: '可以签收', archive: verification.archive }
}

export function guardReopen(todo: EntryRow, receipt?: EntryRow): DeliveryGuard {
  const status = text(todo.status)
  if (!receipt) {
    return { ok: false, code: 'missing', reason: '该待办还没有签收回执，无法重新打开' }
  }
  if (status === TODO_STATUS.SUPPLEMENT) {
    return { ok: true, code: 'ok', reason: '签收回执已处于待补材料状态' }
  }
  if (status !== TODO_STATUS.SIGNED) {
    return { ok: false, code: 'state', reason: `当前状态「${status}」不能重新打开签收回执` }
  }
  const receiptState = text(receipt['回执状态'])
  if (receiptState === RECEIPT_STATE.SUPPLEMENTED || receiptState === RECEIPT_STATE.TRANSFERRED) {
    return { ok: false, code: 'state', reason: '该回执已完成补交或转办，不能再重新打开' }
  }
  return { ok: true, code: 'ok', reason: '可以重新打开签收回执' }
}

/** 补交前的守卫。确认材料实际落在哪一份档上。 */
export function guardSupplement(
  todo: EntryRow,
  receipt: EntryRow | undefined,
  mode: 'original' | 'transfer',
  archives: EntryRow[],
  targetArchiveNo?: string,
): DeliveryGuard & { target?: EntryRow } {
  if (!receipt) {
    return { ok: false, code: 'missing', reason: '没有签收回执，不能补交附件' }
  }
  const status = text(todo.status)
  if (status !== TODO_STATUS.SUPPLEMENT) {
    return {
      ok: false,
      code: 'state',
      reason: `补交附件前请先重新打开签收回执（当前状态「${status}」）`,
    }
  }
  const receiptState = text(receipt['回执状态'])
  if (receiptState === RECEIPT_STATE.SUPPLEMENTED || receiptState === RECEIPT_STATE.TRANSFERRED) {
    return { ok: false, code: 'state', reason: '该回执已补交或转办，不能重复提交' }
  }
  if (mode === 'transfer') {
    const target = targetArchiveNo
      ? findValidArchiveByNumber(archives, targetArchiveNo)
      : undefined
    if (!target) {
      return {
        ok: false,
        code: 'target',
        reason: targetArchiveNo
          ? `替代档案 ${targetArchiveNo} 不存在或已撤回，不能转办`
          : '未找到可承接的替代档案（如 A-18），请先由经办人补登并登记归档',
      }
    }
    if (text(target['区段编号']) && text(todo['区段编号']) && text(target['区段编号']) !== text(todo['区段编号'])) {
      return { ok: false, code: 'target', reason: `替代档案 ${targetArchiveNo} 不属于同一交接区段，不能转办` }
    }
    return { ok: true, code: 'ok', reason: `补充材料将转给档案员按 ${targetArchiveNo} 续办`, target }
  }
  return { ok: true, code: 'ok', reason: '补充材料将补到原交接' }
}

/** 构造签收回执：档号/版本/时间都是签收当时的快照，后续不再改写。 */
export function buildReceipt(
  todo: EntryRow,
  archive: EntryRow,
  receiptId: string,
  operator: string,
  signedAt: string,
  receiptState: string,
): EntryRow {
  return {
    id: 0,
    status: '已签收',
    pending: false,
    abnormal: false,
    回执编号: receiptId,
    待办编号: text(todo['待办编号']),
    原档号: archiveIdentifier(archive),
    档案记录ID: String(archive.id),
    签收版本: materialVersion(archive),
    签收时间: signedAt,
    签收人: operator,
    签收状态: '已签收',
    回执状态: receiptState,
    承接档号: '',
    补交档号: '',
    补交时间: '',
    附件数: '0',
    说明: `签收时档案状态「${text(archive.status) || '已确认'}」`,
  }
}

export function receiptsByArchive(receipts: EntryRow[], archiveNo: string): EntryRow[] {
  const code = text(archiveNo)
  if (!code) return receipts
  return receipts.filter((row) => text(row['原档号']) === code)
}

export function receiptForTodo(receipts: EntryRow[], todo: EntryRow): EntryRow | undefined {
  const receiptNo = text(todo['回执编号'])
  if (receiptNo) {
    const byNo = receipts.find((row) => text(row['回执编号']) === receiptNo)
    if (byNo) return byNo
  }
  return receipts.find((row) => text(row['待办编号']) === text(todo['待办编号']))
}

export function handoverArchiveNumbers(handover: EntryRow): string[] {
  return splitArchiveNumbers(
    text(handover['档号']) || text(handover['档案编号']) || text(handover['交接档号']),
  )
}

/**
 * 交接完成前的核对：档号列表里的每一份档案都必须有有效且已签收的待办。
 * 已撤回的 A-17 不能拿来完成交接；必须改用 A-18 重新核对签收。
 * 已经签收过的历史回执（即使原档后来撤回）仍然有效。
 */
export function evaluateHandover(
  handover: EntryRow,
  todos: EntryRow[],
  archives: EntryRow[],
): { ok: boolean; blockers: string[]; checked: EntryRow[] } {
  const segment = text(handover['交接区段'])
  const numbers = handoverArchiveNumbers(handover)
  const linked = todos.filter((todo) => text(todo['交接记录ID']) === String(handover.id))
  const segmentTodos = segment
    ? todos.filter((todo) => text(todo['区段编号']) === segment)
    : []
  const numberTodos = todos.filter((todo) => numbers.includes(text(todo['档案编号'])))
  const relevant = numbers.length ? numberTodos : segmentTodos
  const checked = [...linked, ...relevant].filter(
    (todo, index, rows) => rows.findIndex((item) => String(item.id) === String(todo.id)) === index,
  )
  const blockers: string[] = []
  const signedFor = (no: string) =>
    [...linked, ...checked].some(
      (todo) => text(todo['档案编号']) === no && isSignedStatus(todo.status),
    )

  // 撤回是终态：撤回前已经生成的回执仍然有效，撤回后不会再补出签收；
  // 补登的 A-18 不能顶替交接单上的 A-17，必须改登记后才生效。
  for (const no of numbers) {
    const validArchive = findValidArchiveByNumber(archives, no)
    const signed = signedFor(no)
    if (!validArchive) {
      const known = findArchivesByNumber(archives, no)
      if (!known.length) {
        blockers.push(`档号 ${no} 尚未登记归档`)
      } else if (!signed) {
        blockers.push(`档号 ${no} 已撤回，未签收的交接不能拿它完成`)
      }
      continue
    }
    if (signed) continue
    if (![...checked, ...linked].some((todo) => text(todo['档案编号']) === no)) {
      blockers.push(`档号 ${no} 还没有生成交付待办`)
      continue
    }
    blockers.push(`档号 ${no} 的交付待办尚未签收`)
  }

  if (!numbers.length) {
    // 没有显式档号的旧交接：只要本区段存在交付待办，就要求至少有一份有效档案已签收。
    if (checked.length) {
      const signedValid = checked.some((todo) => {
        if (!isSignedStatus(todo.status)) return false
        const archive = findArchiveForTodo(todo, archives)
        return !!archive && !isArchiveWithdrawn(archive)
      })
      const signedHistorical = checked.some((todo) => isSignedStatus(todo.status))
      const anyValid = checked.some((todo) => {
        const archive = findArchiveForTodo(todo, archives)
        return !!archive && !isArchiveWithdrawn(archive)
      })
      if (!anyValid && !signedHistorical) {
        const withdrawnNumbers = checked
          .map((todo) => text(todo['档案编号']))
          .filter((no) => findArchivesByNumber(archives, no).some((row) => isArchiveWithdrawn(row)))
        blockers.push(
          withdrawnNumbers.length
            ? `档号 ${withdrawnNumbers.join('、')} 已撤回，未签收的交接不能拿它完成`
            : '本区段没有可用的交付档案',
        )
      } else if (!signedValid && !signedHistorical) {
        blockers.push('本区段的交付待办尚未签收')
      }
    }
  }
  return { ok: blockers.length === 0, blockers, checked }
}

export function formatTimestamp(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
