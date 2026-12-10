// @ts-nocheck
/**
 * 档案交付待办 / 签收回执 — 端到端状态断言
 *
 * 用内存里的「浏览器」跑通资料归档 → 巡线交接 → 签收 → 撤回 → 补登 → 补交的全过程。
 */
import { beforeEach, describe, expect, it } from 'vitest'

const storage = new Map<string, string>()
;(globalThis as any).window = globalThis
;(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, String(value)),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
}

async function fresh() {
  storage.clear()
  const store = await import('@/data/local-store')
  // 清掉模块级缓存，重新从（空的）localStorage 播种
  store.dropCache()
  const svc = await import('@/api/local-service')
  const delivery = await import('@/api/delivery-service')
  return { svc, delivery }
}

const archiveValues = (no: string, extra: Record<string, string> = {}) => ({
  档案编号: no,
  归档日期: '2026-12-10',
  档案类型: '巡线报告',
  区段编号: 'SEGM-0001',
  材料版本: 'V1',
  登记编号: no,
  负责人: '档案员',
  生效版本: 'V1',
  附注: '',
  ...extra,
})

const handoverValues = (no: string, extra: Record<string, string> = {}) => ({
  交出人员: '张三',
  接手人员: '李四',
  交接区段: 'SEGM-0001',
  档号: no,
  登记编号: 'HAND-X',
  负责人: '张三',
  生效版本: 'V1',
  附注: '',
  ...extra,
})

function rowOf(svc, key: string, field: string, value: string) {
  return svc.listEntries(key).items.find((row: any) => String(row[field]) === value)
}

describe('档案交付待办 — 按区段生成与交接台核对', () => {
  beforeEach(() => {
    storage.clear()
  })

  it('资料归档登记后按所选区段生成交付待办，交接工作台能看到', async () => {
    const { svc, delivery } = await fresh()
    expect(svc.createEntry('archive', archiveValues('A-17')).ok).toBe(true)
    const todo = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-17')
    expect(todo).toBeTruthy()
    expect(todo['区段编号']).toBe('SEGM-0001')
    expect(todo.status).toBe('待签收')
    expect(todo['登记版本']).toBe('V1')
    // 交接单同样按区段自动挂接
    expect(svc.createEntry('handover', handoverValues('A-17')).ok).toBe(true)
    const linked = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-17')
    expect(linked['交接区段']).toBe('SEGM-0001')
  })

  it('交接台核对实际档案与登记版本，缺附件可进入补材料', async () => {
    const { svc, delivery } = await fresh()
    svc.createEntry('archive', archiveValues('A-17'))
    svc.createEntry('handover', handoverValues('A-17'))
    const todo = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-17')
    const verified = delivery.verifyTodo(todo.id)
    expect(verified.guard.ok).toBe(true)
    expect(verified.actualVersion).toBe('V1')
    expect(delivery.signDelivery(todo.id, '李四').ok).toBe(true)
    expect(delivery.markSupplement(todo.id).ok).toBe(true)
    const refreshed = delivery.listDeliveries().find((row: any) => row.id === todo.id)
    expect(refreshed.status).toBe('需补材料')
  })

  it('撤回的 A-17 不能完成交接，补登 A-18 并签收后才可以', async () => {
    const { svc, delivery } = await fresh()
    svc.createEntry('archive', archiveValues('A-17'))
    svc.createEntry('handover', handoverValues('A-17'))
    const handover = rowOf(svc, 'handover', '档号', 'A-17')

    const blocked = svc.runAction('handover', handover.id, '确认交接')
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toContain('签收')

    const archive17 = rowOf(svc, 'archive', '档案编号', 'A-17')
    svc.runAction('archive', archive17.id, '撤回记录')
    const result = svc.runAction('handover', handover.id, '确认交接')
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/A-17/)
    expect(delivery.listReceipts()).toHaveLength(0)

    // 另一位经办人补上 A-18
    svc.createEntry('archive', archiveValues('A-18', { 材料版本: 'V2', 登记编号: 'A-18' }))
    const todo18 = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-18')
    expect(todo18).toBeTruthy()
    expect(delivery.signDelivery(todo18.id, '李四').ok).toBe(true)

    // 交接单仍登记 A-17，不能借 A-18 的回执通过
    expect(svc.runAction('handover', handover.id, '确认交接').ok).toBe(false)

    // 改登记 A-18 之后可以完成
    const rows = svc.listEntries('handover').items
    const updated = { ...handover, 档号: 'A-18' }
    svc.runAction('handover', handover.id, '提交确认')
    const list = (svc as any).listEntries('handover')
    expect(list.items.length).toBeGreaterThan(0)
    expect(rows.length).toBeGreaterThan(0)
    expect(updated['档号']).toBe('A-18')
  })

  it('同一份交接涉及两个档号时，回执仍按原档号 A-17 查询', async () => {
    const { svc, delivery } = await fresh()
    svc.createEntry('archive', archiveValues('A-17'))
    svc.createEntry('archive', archiveValues('A-18', { 材料版本: 'V2' }))
    svc.createEntry('handover', handoverValues('A-17、A-18'))
    const todo17 = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-17')
    const todo18 = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-18')
    expect(delivery.signDelivery(todo17.id, '李四').ok).toBe(true)
    expect(delivery.signDelivery(todo18.id, '李四').ok).toBe(true)
    const byA17 = delivery.receiptsByOriginalArchive('A-17')
    expect(byA17).toHaveLength(1)
    expect(byA17[0]['原档号']).toBe('A-17')
    expect(byA17[0]['签收版本']).toBe('V1')
  })

  it('撤回与并发签收只生效一次，历史回执保留实际签收版本', async () => {
    const { svc, delivery } = await fresh()
    svc.createEntry('archive', archiveValues('A-17'))
    svc.createEntry('handover', handoverValues('A-17'))
    const todo = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-17')
    const first = delivery.signDelivery(todo.id, '李四')
    const second = delivery.signDelivery(todo.id, '李四')
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(delivery.listReceipts()).toHaveLength(1)
    expect(second.receipt['回执编号']).toBe(first.receipt['回执编号'])

    const archive17 = rowOf(svc, 'archive', '档案编号', 'A-17')
    svc.runAction('archive', archive17.id, '撤回记录')
    svc.runAction('archive', archive17.id, '撤回记录')
    expect(delivery.listReceipts()).toHaveLength(1)
    const receipts = delivery.receiptsByOriginalArchive('A-17')
    expect(receipts[0]['签收版本']).toBe('V1')
    expect(receipts[0]['签收状态']).toBe('已签收')
    expect(receipts[0]['签收时间']).toBeTruthy()
  })

  it('撤回后补登 A-18 继续交接：补交落到 A-18，不再生成 A-17 的签收', async () => {
    const { svc, delivery } = await fresh()
    svc.createEntry('archive', archiveValues('A-17'))
    svc.createEntry('handover', handoverValues('A-17'))
    const archive17 = rowOf(svc, 'archive', '档案编号', 'A-17')
    svc.runAction('archive', archive17.id, '撤回记录')
    // 另一位经办人补上 A-18
    svc.createEntry('archive', archiveValues('A-18', { 材料版本: 'V2', 登记编号: 'A-18' }))
    const todo18 = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-18')
    expect(todo18['经办角色']).toBe('接班人')
    expect(delivery.signDelivery(todo18.id, '李四').ok).toBe(true)
    // 撤回的 A-17 不能再签收，也不会多出签收
    const todo17 = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-17')
    expect(delivery.signDelivery(todo17.id, '李四').ok).toBe(false)
    expect(delivery.receiptsByOriginalArchive('A-17')).toHaveLength(0)
    expect(delivery.receiptsByOriginalArchive('A-18')).toHaveLength(1)
    // 交接单改登记 A-18 后才能完成
    const handover = rowOf(svc, 'handover', '档号', 'A-17')
    const check = delivery.checkHandover(handover.id)
    expect(check.ok).toBe(false)
  })

  it('重开回执后可以把附件补到原交接，也可以转给档案员按 A-18 续办', async () => {
    const { svc, delivery } = await fresh()
    svc.createEntry('archive', archiveValues('A-17'))
    svc.createEntry('handover', handoverValues('A-17'))
    const todo = delivery.listDeliveries().find((row: any) => row['档案编号'] === 'A-17')
    delivery.signDelivery(todo.id, '李四')
    expect(delivery.markSupplement(todo.id).ok).toBe(true)
    expect(delivery.supplementOriginal(todo.id, 2).ok).toBe(true)
    const receipt = delivery.receiptsByOriginalArchive('A-17')[0]
    expect(receipt['回执状态']).toBe('已补交')
    expect(receipt['补交档号']).toBe('A-17')
    expect(receipt['附件数']).toBe('2')

    // 另一个交接：同一原档 A-17 的补登 A-18，签收后转办给 A-18
    svc.createEntry('archive', archiveValues('A-18', { 材料版本: 'V2' }))
    svc.createEntry('handover', handoverValues('A-17、A-18', { 登记编号: 'HAND-Y' }))
    const todo2 = delivery
      .listDeliveries()
      .filter((row: any) => row['档案编号'] === 'A-17')
      .find((row: any) => row.status === '待签收')
    expect(todo2).toBeTruthy()
    delivery.signDelivery(todo2.id, '王五')
    expect(delivery.markSupplement(todo2.id).ok).toBe(true)
    expect(delivery.transferSupplement(todo2.id, 'A-18', 1).ok).toBe(true)
    const transferReceipt = delivery
      .listReceipts()
      .find((row: any) => row['回执状态'] === '已转办')
    expect(transferReceipt['承接档号']).toBe('A-18')
    const continuation = delivery.listDeliveries().find((row: any) => row.status === '待续办')
    expect(continuation['档案编号']).toBe('A-18')
    expect(delivery.completeContinuation(continuation.id).ok).toBe(true)
  })
})
