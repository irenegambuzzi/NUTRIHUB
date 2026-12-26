import { PAID_BY_OPTIONS } from '../data/constants'

// Made-up rows and amounts for the cases of plan 9P section 5 (the shared bank
// account, November 2026), for the tests only — never live data. The
// payers come from PAID_BY_OPTIONS (never written out here).
//   October 2026: household +€1780.60, first person +€1209.75, second
//   +€570.85 (no transfer, no Joint row); the 27/10 Shared expense €268.58
//   with parts €100.00 / €168.58.
//   November 2026: the 14/11 purchases €120.55 paid by Joint; transfers
//   second → Joint €250 (13/11) + €15 (14/11), first → Joint €250 (13/11);
//   Joint's starting balance €40.30 (01/11/2026).
export const [P1, P2] = PAID_BY_OPTIONS.filter((o) => o.kind === 'person').map((o) => o.value)
export const JOINT = 'joint'
export const label = (code) => PAID_BY_OPTIONS.find((o) => o.value === code).label

const parts = (a, b) => ({ [`part_${P1}`]: a, [`part_${P2}`]: b })
let n = 0
const spent = (amount, paidBy, date, extra = {}) => ({ id: `x${++n}`, description: `TEST expense ${n}`, amount, category_id: 'groceries', expense_date: date, paid_by: paidBy, ...parts(null, null), ...extra })
const earned = (amount, receivedBy, date) => ({ id: `i${++n}`, amount, income_date: date, category_id: 'salary', received_by: receivedBy, source: `TEST income ${n}` })
const moved = (id, from, to, amount, date, note = null) => ({ id, transfer_date: date, from_code: from, to_code: to, amount, note, created_at: `${date}T10:00:00Z` })

export const OCTOBER = {
  expenses: [spent(640.25, P1, '2026-10-10'), spent(610.57, P2, '2026-10-11'), spent(268.58, 'shared', '2026-10-27', { description: 'TEST condo fees', ...parts(100, 168.58) })],
  income: [earned(1950, P1, '2026-10-05'), earned(1350, P2, '2026-10-05')],
}

export const NOVEMBER = {
  expenses: [spent(384.2, P1, '2026-11-10'), spent(547.35, P2, '2026-11-11'), spent(92.15, JOINT, '2026-11-14', { description: 'TEST shop A' }), spent(28.4, JOINT, '2026-11-14', { description: 'TEST shop B' })],
  income: [earned(2050, P1, '2026-11-05'), earned(1350, P2, '2026-11-05')],
  transfers: [
    moved('t-start', null, JOINT, 40.3, '2026-11-01'),
    moved('t-1', P2, JOINT, 250, '2026-11-13', 'TEST deposit'),
    moved('t-2', P1, JOINT, 250, '2026-11-13'),
    moved('t-3', P2, JOINT, 15, '2026-11-14'),
  ],
}

// The K228 example: first → second €50 in November.
export const PERSON_TO_PERSON = moved('t-4', P1, P2, 50, '2026-11-16')

// Fixture B of Update round prompt 2b (K233, K234): fixture A + one made-up
// Joint expense €600.00 on 20/11/2026 → Joint −€165.25 (434.75 − 600.00).
export const JOINT_600 = spent(600, JOINT, '2026-11-20', { description: 'TEST big Joint expense' })
