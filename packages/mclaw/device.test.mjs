// 设备号按账号固定（magpie-community/plugins#2776）：同一账号每次都发同一个 device id
// 和 tid，两个账号不共用，解不出手机号的票退回本进程的值。
import './nonet.mjs'
import { expect, test } from 'bun:test'
import { _internal } from './index.mjs'
import { TICKET_A, TICKET_B } from './fake.mjs'

const deviceIn = (h) => h['x-deviceinfo'].split('|')[6]

test('one account sends the same device id and tid every time, and its own', () => {
  const a1 = _internal.appHeaders(TICKET_A)
  const a2 = _internal.appHeaders(TICKET_A)
  const b = _internal.appHeaders(TICKET_B)
  expect(deviceIn(a1)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(a1['x-yun-tid']).toMatch(/^[0-9a-f-]{36}$/)
  expect(deviceIn(a2)).toBe(deviceIn(a1))
  expect(a2['x-yun-tid']).toBe(a1['x-yun-tid'])
  expect(a1['x-yun-client-info'].split('|')[6]).toBe(deviceIn(a1))
  expect(deviceIn(b)).not.toBe(deviceIn(a1))
  expect(b['x-yun-tid']).not.toBe(a1['x-yun-tid'])
  expect(a1['x-yun-tid']).not.toBe(deviceIn(a1))
})

test('the id follows the full phone number, not the ticket around it', () => {
  const raw = Buffer.from(TICKET_A.replace(/^Basic\s+/i, ''), 'base64').toString('utf8')
  const renewed = 'Basic ' + Buffer.from(raw.replace(/\|[^|]*$/, '|rotated'), 'utf8').toString('base64')
  expect(renewed).not.toBe(TICKET_A)
  expect(_internal.deviceOf(renewed)).toEqual(_internal.deviceOf(TICKET_A))
})

test('a ticket with no phone number falls back to this process\'s ids', () => {
  const x = _internal.deviceOf('Basic bm9waG9uZQ==')
  expect(_internal.deviceOf('garbage')).toEqual(x)
  expect(x.device).not.toBe(_internal.deviceOf(TICKET_A).device)
})
