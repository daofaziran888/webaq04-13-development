import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  DELIVERY_MODULE,
  EVENT_MODULE,
  RECEIPT_MODULE,
  RECEIPT_STATE,
  TODO_STATUS,
  archiveIdentifier,
  archiveToken,
  buildReceipt,
  evaluateHandover,
  findArchiveForTodo,
  findValidArchiveByNumber,
  formatTimestamp,
  guardReopen,
  guardSign,
  guardSupplement,
  handoverArchiveNumbers,
  isArchiveWithdrawn,
  isSignedStatus,
  materialVersion,
  receiptForTodo,
  text,
} from '@/domain/delivery'
import type { ActionResult } from '@/data/types'

/**
 * 档案交付待办 / 签收回执的本地服务。
 *
 * 所有写操作都从 localStorage 重新读取最新数据再落盘；签收与撤回都带状态守卫，
 * 同一待办只会生成一张回执、同一份档案只记录一次撤回。
 */

function nextNumber(rows: EntryRow[], field: string, prefix: string): string {
  const max = rows.reduce((current, row) => {
    const match = text(row[field]).match(new RegExp(`^${prefix}-(\\d+)$`))
    return match ? Math.max(current, Number(match[1])) : current
  }, 0)
  return `${prefix}-${String(max + 1).padStart(4, '0')}`
}

function recordEvent(kind: string, subject: string, detail: string, extra: Partial<EntryRow> = {}): void {
  const rows = listRows(EVENT_MODULE)
  const dedupeKey = `${kind}|${subject}|${detail}`
  if (rows.some((row) => text(row['事件键']) === dedupeKey)) return
  const entry: EntryRow = {
    id: Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1,
    status: '已记录',
    pending: false,
    abnormal: false,
    事件编号: nextNumber(rows, '事件编号', 'EVT'),
    事件键: dedupeKey,
    时间: formatTimestamp(),
    类型: kind,
    主题: subject,
    详情: detail,
    ...extra,
  }
  saveRows(EVENT_MODULE, [...rows, entry])
}

let reconciling = false

export function listDeliveries(): EntryRow[] {
  if (!reconciling) reconcileDeliveries()
  return listRows(DELIVERY_MODULE)
}

/**
 * 让待办与实际数据自洽：已登记的档案按区段有且只有一条待办；
 * 已撤回的档案不会再补出待签收的待办（历史回执保留）。
 * 这样直接导入/恢复的归档与交接数据也能在交接台核对。
 */
export function reconcileDeliveries(): void {
  reconciling = true
  try {
    const archives = listRows('archive')
    const handovers = listRows('handover').filter((row) => text(row.status) !== '已撤回')
    for (const archive of archives) {
      if (isArchiveWithdrawn(archive)) continue
      if (text(archive.status) !== '已确认') continue
      const code = archiveIdentifier(archive)
      const segment = text(archive['区段编号'])
      const matched = handovers.filter((row) => {
        const numbers = handoverArchiveNumbers(row)
        if (numbers.length) {
          if (numbers.includes(code)) return true
          // 交接登记的是已撤回/失效档号时，同区段补登的新档也归到这张交接
          return numbers.some((no) => {
            if (no === code) return false
            const known = archives.filter((item) => text(item['档案编号']) === no)
            return !known.length || known.some((item) => isArchiveWithdrawn(item))
          }) && !!segment && text(row['交接区段']) === segment
        }
        return !!segment && text(row['交接区段']) === segment
      })
      if (matched.length) {
        for (const handover of matched) ensureTodoForArchive(archive, handover)
      } else {
        ensureTodoForArchive(archive)
      }
    }
  } finally {
    reconciling = false
  }
}

export function listReceipts(): EntryRow[] {
  return listRows(RECEIPT_MODULE)
}

export function listDeliveryEvents(): EntryRow[] {
  return listRows(EVENT_MODULE)
}

/** 为一份已登记的档案生成（或核对）交付待办。 */
export function ensureTodoForArchive(archive: EntryRow, handover?: EntryRow): EntryRow | undefined {
  if (isArchiveWithdrawn(archive)) return undefined
  const code = archiveIdentifier(archive)
  const segment = text(archive['区段编号'])
  const todos = listRows(DELIVERY_MODULE)
  const existing = todos.find((todo) => {
    if (text(todo['档案记录ID']) !== String(archive.id) || text(todo['档案编号']) !== code) return false
    // 同一份档案挂到另一张交接单时，另起一条待办；每张交接各自签收。
    if (!handover) return true
    return text(todo['交接记录ID']) === String(handover.id) || !text(todo['交接记录ID'])
  })
  if (existing) {
    const next = { ...existing }
    let changed = false
    if (text(next['登记版本']) !== materialVersion(archive)) {
      next['登记版本'] = materialVersion(archive)
      changed = true
    }
    if (!text(next['区段编号']) && segment) {
      next['区段编号'] = segment
      changed = true
    }
    if (handover) {
      next['交接记录ID'] = String(handover.id)
      next['交接记录号'] = text(handover['登记编号'])
      next['交接区段'] = text(handover['交接区段'])
      next['交出人员'] = text(handover['交出人员'])
      next['接手人员'] = text(handover['接手人员'])
      changed = true
    }
    if (changed) {
      next['更新时间'] = formatTimestamp()
      saveRows(DELIVERY_MODULE, todos.map((row) => (row.id === existing.id ? next : row)))
    }
    return next
  }
  const todo: EntryRow = {
    id: Math.max(0, ...todos.map((row) => Number(row.id) || 0)) + 1,
    status: TODO_STATUS.PENDING,
    pending: true,
    abnormal: false,
    待办编号: nextNumber(todos, '待办编号', 'DLV'),
    交接记录ID: handover ? String(handover.id) : '',
    交接记录号: handover ? text(handover['登记编号']) : '',
    档案记录ID: String(archive.id),
    档案编号: code,
    区段编号: segment,
    登记版本: materialVersion(archive),
    登记令牌: archiveToken(archive),
    交接区段: handover ? text(handover['交接区段']) : segment,
    交出人员: handover ? text(handover['交出人员']) : '',
    接手人员: handover ? text(handover['接手人员']) : '',
    经办角色: '接班人',
    补交档号: '',
    回执编号: '',
    撤回原因: '',
    备注: `由档案 ${code} 登记生成`,
    更新时间: formatTimestamp(),
  }
  saveRows(DELIVERY_MODULE, [...todos, todo])
  recordEvent('生成待办', code, `按区段 ${segment || '未填写'} 生成交付待办 ${todo['待办编号']}`, {
    待办编号: text(todo['待办编号']),
    档号: code,
  })
  return todo
}

/** 资料归档登记完成后调用：按档案的区段落一条交付待办，并挂到同区段的交接上。 */
export function onArchiveRegistered(archive: EntryRow): EntryRow | undefined {
  const code = archiveIdentifier(archive)
  const segment = text(archive['区段编号'])
  const handovers = listRows('handover').filter((row) => {
    if (text(row.status) === '已撤回') return false
    const numbers = handoverArchiveNumbers(row)
    if (numbers.includes(code)) return true
    if (numbers.length) {
      // 交接单上列的档号已撤回/不存在时，补登的新档也按同一区段挂上来。
      const listed = numbers.some((no) => {
        const known = listRows('archive').filter((item) => text(item['档案编号']) === no)
        return !known.length || known.some((item) => isArchiveWithdrawn(item))
      })
      return listed && !!segment && text(row['交接区段']) === segment
    }
    return !!segment && text(row['交接区段']) === segment
  })
  let todo: EntryRow | undefined
  if (handovers.length) {
    for (const handover of handovers) {
      const linked = ensureTodoForArchive(archive, handover)
      todo = todo ?? linked
      if (linked && text(linked['交接记录ID']) !== String(handover.id)) {
        const rows = listDeliveries()
        const next = rows.map((row) =>
          row.id === linked.id
            ? {
                ...row,
                交接记录ID: String(handover.id),
                交接记录号: text(handover['登记编号']),
                交接区段: text(handover['交接区段']),
                交出人员: text(handover['交出人员']),
                接手人员: text(handover['接手人员']),
                更新时间: formatTimestamp(),
              }
            : row,
        )
        saveRows(DELIVERY_MODULE, next)
        todo = next.find((row) => row.id === linked.id) ?? linked
      }
    }
  } else {
    todo = ensureTodoForArchive(archive)
  }
  return todo
}

/** 归档员撤回：未签收的待办一并撤回；已生成回执的历史签收保持原样。 */
export function onArchiveWithdrawn(archive: EntryRow, reason = '归档员撤回原档'): void {
  const code = archiveIdentifier(archive)
  const todos = listDeliveries()
  let changed = false
  const next = todos.map((todo) => {
    if (text(todo['档案记录ID']) !== String(archive.id) && text(todo['档案编号']) !== code) return todo
    if (isSignedStatus(todo.status) || text(todo.status) === TODO_STATUS.WITHDRAWN) return todo
    changed = true
    return {
      ...todo,
      status: TODO_STATUS.WITHDRAWN,
      pending: false,
      abnormal: true,
      撤回原因: reason,
      更新时间: formatTimestamp(),
    }
  })
  if (changed) {
    saveRows(DELIVERY_MODULE, next)
    recordEvent('撤回待办', code, `${reason}，未签收的交付待办不再可用`, { 档号: code })
  }
}

/** 交接台核对：返回实际档案与登记的版本。 */
export function verifyTodo(todoId: number | string) {
  const todo = listDeliveries().find((row) => String(row.id) === String(todoId))
  if (!todo) return null
  const archives = listRows('archive')
  const archive = findArchiveForTodo(todo, archives)
  return {
    todo,
    archive,
    registeredVersion: text(todo['登记版本']) || 'V1',
    actualVersion: archive ? materialVersion(archive) : '',
    archiveStatus: archive ? text(archive.status) : '不存在',
    guard: guardSign(todo, archives),
  }
}

/** 接班人核对原件后签收。重复签收不会生成第二张回执。 */
export function signDelivery(todoId: number | string, operator: string): ActionResult & { receipt?: EntryRow } {
  const todos = listDeliveries()
  const index = todos.findIndex((row) => String(row.id) === String(todoId))
  if (index < 0) return { ok: false, message: '没有找到该档案交付待办' }
  const todo = todos[index]
  const receipts = listReceipts()
  const existing = receipts.find((row) => text(row['待办编号']) === text(todo['待办编号']))
  if (existing) {
    // 并发签收只生效一次：已经有回执就把原回执返回，不生成第二张。
    return { ok: true, message: `该待办已签收，回执 ${text(existing['回执编号'])} 保持不变`, receipt: existing }
  }
  const archives = listRows('archive')
  const guard = guardSign(todo, archives)
  if (!guard.ok) {
    return { ok: false, message: guard.reason }
  }
  const archive = guard.archive as EntryRow
  const receipt = buildReceipt(
    todo,
    archive,
    nextNumber(receipts, '回执编号', 'RCP'),
    operator || text(todo['接手人员']) || '接班人',
    formatTimestamp(),
    RECEIPT_STATE.OPENABLE,
  )
  receipt.id = Math.max(0, ...receipts.map((row) => Number(row.id) || 0)) + 1
  saveRows(RECEIPT_MODULE, [...receipts, receipt])
  const updated: EntryRow = {
    ...todo,
    status: TODO_STATUS.SIGNED,
    pending: false,
    abnormal: false,
    回执编号: text(receipt['回执编号']),
    签收版本: text(receipt['签收版本']),
    签收时间: text(receipt['签收时间']),
    签收人: text(receipt['签收人']),
    更新时间: formatTimestamp(),
  }
  const nextTodos = [...todos]
  nextTodos[index] = updated
  saveRows(DELIVERY_MODULE, nextTodos)
  recordEvent('签收', text(todo['档案编号']), `回执 ${text(receipt['回执编号'])} 按原档号 ${text(receipt['原档号'])} 签收，材料版本 ${text(receipt['签收版本'])}`, {
    待办编号: text(todo['待办编号']),
    档号: text(todo['档案编号']),
  })
  return { ok: true, message: `已完成原件查验并签收，回执 ${text(receipt['回执编号'])}`, receipt }
}

/** 原件查验时发现缺附件，进入补材料。 */
export function markSupplement(todoId: number | string): ActionResult {
  const todos = listDeliveries()
  const index = todos.findIndex((row) => String(row.id) === String(todoId))
  if (index < 0) return { ok: false, message: '没有找到该档案交付待办' }
  const todo = todos[index]
  const receipts = listReceipts()
  const receipt = receiptForTodo(receipts, todo)
  const guard = guardReopen(todo, receipt)
  if (!guard.ok) return { ok: false, message: guard.reason }
  if (text(todo.status) === TODO_STATUS.SUPPLEMENT) {
    return { ok: true, message: '该待办已处于补材料状态' }
  }
  const updated = {
    ...todo,
    status: TODO_STATUS.SUPPLEMENT,
    pending: true,
    abnormal: false,
    更新时间: formatTimestamp(),
  }
  const nextTodos = [...todos]
  nextTodos[index] = updated
  saveRows(DELIVERY_MODULE, nextTodos)
  if (receipt) {
    saveRows(
      RECEIPT_MODULE,
      receipts.map((row) =>
        row.id === receipt.id ? { ...row, 回执状态: RECEIPT_STATE.SUPPLEMENT } : row,
      ),
    )
  }
  recordEvent('进入补材料', text(todo['档案编号']), '签收回执保持可重开，等待补交附件', {
    待办编号: text(todo['待办编号']),
    档号: text(todo['档案编号']),
  })
  return { ok: true, message: '已进入补材料，签收回执可随时重开' }
}

/** 重开签收回执（不改写原签收版本与时间）。 */
export function reopenReceipt(todoId: number | string): ActionResult {
  const todos = listDeliveries()
  const index = todos.findIndex((row) => String(row.id) === String(todoId))
  if (index < 0) return { ok: false, message: '没有找到该档案交付待办' }
  const todo = todos[index]
  const receipt = receiptForTodo(listReceipts(), todo)
  const guard = guardReopen(todo, receipt)
  if (!guard.ok) return { ok: false, message: guard.reason }
  if (text(todo.status) !== TODO_STATUS.SUPPLEMENT) {
    const nextTodos = [...todos]
    nextTodos[index] = {
      ...todo,
      status: TODO_STATUS.SUPPLEMENT,
      pending: true,
      更新时间: formatTimestamp(),
    }
    saveRows(DELIVERY_MODULE, nextTodos)
  }
  recordEvent('重开回执', text(todo['档案编号']), `重开签收回执 ${text(receipt?.['回执编号'])} 补交附件`, {
    待办编号: text(todo['待办编号']),
    档号: text(todo['档案编号']),
  })
  return { ok: true, message: `已重开签收回执 ${text(receipt?.['回执编号'])}` }
}

function applySupplement(
  todoId: number | string,
  mode: 'original' | 'transfer',
  targetArchiveNo: string,
  attachmentCount: number,
): ActionResult {
  const todos = listDeliveries()
  const index = todos.findIndex((row) => String(row.id) === String(todoId))
  if (index < 0) return { ok: false, message: '没有找到该档案交付待办' }
  const todo = todos[index]
  const receipts = listReceipts()
  const receipt = receiptForTodo(receipts, todo)
  const archives = listRows('archive')
  const guard = guardSupplement(todo, receipt, mode, archives, targetArchiveNo)
  if (!guard.ok) return { ok: false, message: guard.reason }
  const attachments = Math.max(1, attachmentCount || 1)
  const targetNo = mode === 'transfer' ? text(guard.target?.['档案编号']) : text(receipt?.['原档号'])
  const nextReceipt: EntryRow = {
    ...(receipt as EntryRow),
    回执状态: mode === 'transfer' ? RECEIPT_STATE.TRANSFERRED : RECEIPT_STATE.SUPPLEMENTED,
    承接档号: mode === 'transfer' ? targetNo : text(receipt?.['承接档号']),
    补交档号: targetNo,
    补交时间: formatTimestamp(),
    附件数: String(Number(text(receipt?.['附件数']) || 0) + attachments),
  }
  saveRows(
    RECEIPT_MODULE,
    receipts.map((row) => (row.id === receipt?.id ? nextReceipt : row)),
  )
  const nextTodos = [...todos]
  let continuation: EntryRow | undefined
  if (mode === 'transfer') {
    nextTodos[index] = {
      ...todo,
      status: TODO_STATUS.TRANSFERRED,
      pending: false,
      补交档号: targetNo,
      更新时间: formatTimestamp(),
    }
    if (guard.target) {
      const all = [...nextTodos]
      continuation = {
        id: Math.max(0, ...all.map((row) => Number(row.id) || 0)) + 1,
        status: TODO_STATUS.CONTINUATION,
        pending: true,
        abnormal: false,
        待办编号: nextNumber(all, '待办编号', 'DLV'),
        交接记录ID: text(todo['交接记录ID']),
        交接记录号: text(todo['交接记录号']),
        档案记录ID: String(guard.target.id),
        档案编号: targetNo,
        区段编号: text(todo['区段编号']),
        登记版本: materialVersion(guard.target),
        登记令牌: archiveToken(guard.target),
        交接区段: text(todo['交接区段']),
        交出人员: text(todo['交出人员']),
        接手人员: text(todo['接手人员']),
        经办角色: '档案员',
        补交档号: '',
        回执编号: '',
        撤回原因: '',
        备注: `由 ${text(todo['档案编号'])} 的补交转办，按 ${targetNo} 续办`,
        原签收回执: text(receipt?.['回执编号']),
        更新时间: formatTimestamp(),
      }
      all.push(continuation)
      nextTodos.push(continuation)
    }
    saveRows(DELIVERY_MODULE, nextTodos)
  } else {
    nextTodos[index] = {
      ...todo,
      status: TODO_STATUS.SUPPLEMENTED,
      pending: false,
      补交档号: targetNo,
      更新时间: formatTimestamp(),
    }
    saveRows(DELIVERY_MODULE, nextTodos)
  }
  recordEvent(
    mode === 'transfer' ? '补交转办' : '补交附件',
    text(todo['档案编号']),
    mode === 'transfer'
      ? `保留原签收 ${text(receipt?.['回执编号'])}，补充材料转给档案员按 ${targetNo} 续办`
      : `附件补到原交接，回执 ${text(receipt?.['回执编号'])} 仍按原档号 ${text(receipt?.['原档号'])} 查询`,
    {
      待办编号: text(todo['待办编号']),
      档号: targetNo,
      附件数: String(attachments),
    },
  )
  return {
    ok: true,
    message:
      mode === 'transfer'
        ? `已保留原签收，补充材料转给档案员按 ${targetNo} 续办`
        : `附件已补到原交接，原签收仍按 ${text(receipt?.['原档号'])} 查询`,
  }
}

export function supplementOriginal(todoId: number | string, attachmentCount = 1): ActionResult {
  return applySupplement(todoId, 'original', '', attachmentCount)
}

export function transferSupplement(todoId: number | string, targetArchiveNo: string, attachmentCount = 1): ActionResult {
  return applySupplement(todoId, 'transfer', targetArchiveNo, attachmentCount)
}

/** 档案员完成续办（针对转办生成的待续办任务）。 */
export function completeContinuation(todoId: number | string): ActionResult {
  const todos = listDeliveries()
  const index = todos.findIndex((row) => String(row.id) === String(todoId))
  if (index < 0) return { ok: false, message: '没有找到该档案交付待办' }
  const todo = todos[index]
  if (text(todo.status) !== TODO_STATUS.CONTINUATION) {
    return { ok: false, message: `当前状态「${text(todo.status)}」不是待续办` }
  }
  const next = [...todos]
  next[index] = { ...todo, status: TODO_STATUS.CONTINUED, pending: false, 更新时间: formatTimestamp() }
  saveRows(DELIVERY_MODULE, next)
  recordEvent('续办完成', text(todo['档案编号']), `档案员按 ${text(todo['档案编号'])} 完成续办`, {
    待办编号: text(todo['待办编号']),
    档号: text(todo['档案编号']),
  })
  return { ok: true, message: `已按 ${text(todo['档案编号'])} 完成续办` }
}

export function receiptsByOriginalArchive(archiveNo: string): EntryRow[] {
  const code = text(archiveNo)
  const rows = listReceipts()
  if (!code) return rows
  return rows.filter((row) => text(row['原档号']) === code)
}

/** 巡线交接确认前，核对档号列表里每一份档案的有效性与签收状态。 */
export function checkHandover(handoverId: number | string) {
  const handover = listRows('handover').find((row) => String(row.id) === String(handoverId))
  if (!handover) return null
  return {
    handover,
    ...evaluateHandover(handover, listDeliveries(), listRows('archive')),
  }
}

export function confirmHandover(handoverId: number | string): ActionResult {
  const rows = listRows('handover')
  const index = rows.findIndex((row) => String(row.id) === String(handoverId))
  if (index < 0) return { ok: false, message: '没有找到该巡线交接' }
  const handover = rows[index]
  if (text(handover.status) === '已确认') {
    return { ok: true, message: '该巡线交接已确认，不会重复生效' }
  }
  const check = evaluateHandover(handover, listDeliveries(), listRows('archive'))
  if (!check.ok) return { ok: false, message: `交接未完成：${check.blockers.join('；')}` }
  const next = [...rows]
  next[index] = {
    ...handover,
    status: '已确认',
    pending: false,
    abnormal: false,
    确认时间: formatTimestamp(),
  }
  saveRows('handover', next)
  recordEvent('确认交接', text(handover['登记编号']), `交接区段 ${text(handover['交接区段'])} 完成核对`, {
    档号: handoverArchiveNumbers(handover).join('、'),
  })
  return { ok: true, message: '交接已完成，交付档案核对通过' }
}

/** 登记交接单时，把档号对应的交付待办挂到这张交接上。 */
export function linkHandoverTodos(handover: EntryRow): void {
  const numbers = handoverArchiveNumbers(handover)
  const segment = text(handover['交接区段'])
  const archives = listRows('archive')
  const codes = numbers.length
    ? numbers
    : [...new Set(listRows(DELIVERY_MODULE).filter((todo) => text(todo['区段编号']) === segment).map((todo) => text(todo['档案编号'])))]
  for (const code of codes) {
    const archive = findValidArchiveByNumber(archives, code) ?? archives.filter((row) => text(row['档案编号']) === code)[0]
    if (!archive) continue
    if (isArchiveWithdrawn(archive)) {
      onArchiveWithdrawn(archive, '交接登记时发现原档已撤回')
      continue
    }
    ensureTodoForArchive(archive, handover)
  }
}

/**
 * 交接单登记的档号已撤回时，用同一区段里已签收的替代档（如 A-18）换下原档号。
 * 历史签收回执仍按原档号保留，交接单上留痕原档号。
 */
export function replaceHandoverArchive(handoverId: number | string, newArchiveNo: string): ActionResult {
  const rows = listRows('handover')
  const index = rows.findIndex((row) => String(row.id) === String(handoverId))
  if (index < 0) return { ok: false, message: '没有找到该巡线交接' }
  const handover = rows[index]
  if (text(handover.status) === '已确认') {
    return { ok: false, message: '交接已确认，不能再更换档号' }
  }
  const code = text(newArchiveNo)
  const archive = findValidArchiveByNumber(listRows('archive'), code)
  if (!archive) return { ok: false, message: `替代档案 ${code} 不存在或已撤回` }
  const segment = text(handover['交接区段'])
  if (segment && text(archive['区段编号']) && segment !== text(archive['区段编号'])) {
    return { ok: false, message: `替代档案 ${code} 不属于交接区段 ${segment}` }
  }
  const signed = listDeliveries().some(
    (todo) =>
      text(todo['档案编号']) === code &&
      String(todo['交接记录ID']) === String(handover.id) &&
      isSignedStatus(todo.status),
  )
  if (!signed) {
    return { ok: false, message: `替代档案 ${code} 尚未在本次交接签收，不能换下原档号` }
  }
  const withdrawnCodes = handoverArchiveNumbers(handover).filter((no) =>
    listRows('archive')
      .filter((item) => text(item['档案编号']) === no)
      .some((item) => isArchiveWithdrawn(item)),
  )
  if (!withdrawnCodes.length) {
    return { ok: false, message: '本次交接没有已撤回的原档号，无需更换' }
  }
  const nextNumbers = handoverArchiveNumbers(handover)
    .filter((no) => !withdrawnCodes.includes(no) || no === code)
  if (!nextNumbers.includes(code)) nextNumbers.push(code)
  const note = `原档号 ${withdrawnCodes.join('、')} 已撤回，改用 ${code}（${text(archive['材料版本']) || 'V1'}）`
  const next = [...rows]
  next[index] = {
    ...handover,
    档号: nextNumbers.join('、'),
    原档号: [...new Set([text(handover['原档号']), ...withdrawnCodes].filter(Boolean))].join('、'),
    附注: [text(handover['附注']), note].filter(Boolean).join('；'),
  }
  saveRows('handover', next)
  recordEvent('更换档号', text(handover['登记编号']), note, {
    档号: code,
  })
  return { ok: true, message: `已改用 ${code} 重新核对，原档号 ${withdrawnCodes.join('、')} 仅保留在回执与留痕中` }
}

export function receiptSummary(): { signed: number; open: number; transferred: number } {
  const rows = listReceipts()
  return {
    signed: rows.filter((row) => text(row['回执状态']) !== RECEIPT_STATE.TRANSFERRED).length,
    open: rows.filter((row) => text(row['回执状态']) === RECEIPT_STATE.OPENABLE || text(row['回执状态']) === RECEIPT_STATE.SUPPLEMENT).length,
    transferred: rows.filter((row) => text(row['回执状态']) === RECEIPT_STATE.TRANSFERRED).length,
  }
}
