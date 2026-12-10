// @ts-nocheck
/** 档案交付待办 / 签收回执 — 纯领域规则断言 */
import { describe, expect, it } from 'vitest'

import {
  evaluateHandover,
  guardReopen,
  guardSign,
  guardSupplement,
  verifyDelivery,
} from '@/domain/delivery'

function row(overrides = {}) {
  return { id: 1, status: '已确认', pending: false, abnormal: false, ...overrides }
}

const todo = (overrides = {}) =>
  row({
    id: 10,
    待办编号: 'DLV-0010',
    档案记录ID: '3',
    档案编号: 'A-17',
    区段编号: 'SEGM-0001',
    登记版本: 'V1',
    交接记录ID: '5',
    交接区段: 'SEGM-0001',
    status: '待签收',
    ...overrides,
  })

const receipt = (overrides = {}) =>
  row({
    id: 20,
    回执编号: 'RCP-0020',
    待办编号: 'DLV-0010',
    原档号: 'A-17',
    签收版本: 'V1',
    签收状态: '已签收',
    回执状态: '可重开',
    ...overrides,
  })

describe('交付待办核对', () => {
  it('登记版本一致时才允许签收', () => {
    const archives = [row({ id: 3, 档案编号: 'A-17', 材料版本: 'V2', status: '已确认' })]
    const verified = verifyDelivery(todo(), archives)
    expect(verified.code).toBe('version')
    expect(verified.actualVersion).toBe('V2')
    expect(guardSign(todo(), archives).ok).toBe(false)
    expect(guardSign(todo(), archives).code).toBe('version')
  })

  it('已撤回的档案不能再签收', () => {
    const archives = [row({ id: 3, 档案编号: 'A-17', 材料版本: 'V1', status: '已撤回' })]
    const guard = guardSign(todo(), archives)
    expect(guard.ok).toBe(false)
    expect(guard.reason).toContain('撤回')
  })

  it('已签收的待办不会重复签收', () => {
    const archives = [row({ id: 3, 档案编号: 'A-17', 材料版本: 'V1' })]
    const guard = guardSign(todo({ status: '已签收' }), archives)
    expect(guard.ok).toBe(false)
    expect(guard.code).toBe('signed')
  })

  it('重开回执只在已签收/需补材料时允许', () => {
    expect(guardReopen(todo({ status: '需补材料' }), receipt({ 回执状态: '待补材料' })).ok).toBe(true)
    expect(guardReopen(todo({ status: '已签收' }), receipt()).ok).toBe(true)
    expect(guardReopen(todo({ status: '已撤回' }), receipt()).ok).toBe(false)
    expect(guardReopen(todo({ status: '已签收' }), receipt({ 回执状态: '已补交' })).ok).toBe(false)
  })

  it('补交必须基于已重开的回执，且转办目标必须有效', () => {
    const archives = [row({ id: 4, 档案编号: 'A-18', 材料版本: 'V2', 区段编号: 'SEGM-0001' })]
    expect(guardSupplement(todo(), receipt(), 'original', archives).ok).toBe(false)
    expect(
      guardSupplement(todo({ status: '需补材料' }), receipt({ 回执状态: '待补材料' }), 'original', archives).ok,
    ).toBe(true)
    expect(
      guardSupplement(todo({ status: '需补材料' }), receipt({ 回执状态: '待补材料' }), 'transfer', archives, 'A-18').ok,
    ).toBe(true)
    expect(
      guardSupplement(todo({ status: '需补材料' }), receipt({ 回执状态: '待补材料' }), 'transfer', archives, 'A-99').code,
    ).toBe('target')
    expect(
      guardSupplement(
        todo({ status: '需补材料' }),
        receipt({ 回执状态: '待补材料' }),
        'transfer',
        [row({ id: 4, 档案编号: 'A-18', status: '已撤回', 区段编号: 'SEGM-0001' })],
        'A-18',
      ).ok,
    ).toBe(false)
  })
})

describe('交接前的交付核对', () => {
  const handover = (overrides = {}) =>
    row({ id: 5, 登记编号: 'HAND-0005', 交接区段: 'SEGM-0001', 档号: 'A-17', ...overrides })

  it('未签收时不能完成交接', () => {
    const result = evaluateHandover(handover(), [todo()], [row({ id: 3, 档案编号: 'A-17', 材料版本: 'V1' })])
    expect(result.ok).toBe(false)
    expect(result.blockers.join()).toContain('尚未签收')
  })

  it('撤回前已签收的 A-17 仍是有效签收，不会因为撤回被作废', () => {
    const archives = [row({ id: 3, 档案编号: 'A-17', 材料版本: 'V1', status: '已撤回' })]
    const result = evaluateHandover(handover(), [todo({ status: '已签收' })], archives)
    expect(result.ok).toBe(true)
  })

  it('未签收时原档撤回，同样不能完成交接', () => {
    const archives = [row({ id: 3, 档案编号: 'A-17', 材料版本: 'V1', status: '已撤回' })]
    const result = evaluateHandover(handover(), [todo()], archives)
    expect(result.ok).toBe(false)
    expect(result.blockers.join()).toContain('A-17')
  })

  it('已签收的历史回执在档案撤回后仍然有效', () => {
    const archives = [row({ id: 3, 档案编号: 'A-17', 材料版本: 'V1', status: '已撤回' })]
    const result = evaluateHandover(handover(), [todo({ status: '已签收' })], archives)
    expect(result.ok).toBe(true)
  })

  it('两个档号时按各自的签收核对', () => {
    const archives = [
      row({ id: 3, 档案编号: 'A-17', 材料版本: 'V1' }),
      row({ id: 4, 档案编号: 'A-18', 材料版本: 'V2' }),
    ]
    const todos = [
      todo({ id: 10, 档案编号: 'A-17', status: '已签收' }),
      todo({ id: 11, 档案编号: 'A-18', 档案记录ID: '4', 登记版本: 'V2' }),
    ]
    const result = evaluateHandover(handover({ 档号: 'A-17、A-18' }), todos, archives)
    expect(result.ok).toBe(false)
    expect(result.blockers.join()).toContain('A-18')
    const signed = evaluateHandover(
      handover({ 档号: 'A-17、A-18' }),
      [todos[0], { ...todos[1], status: '已签收' }],
      archives,
    )
    expect(signed.ok).toBe(true)
  })
})
