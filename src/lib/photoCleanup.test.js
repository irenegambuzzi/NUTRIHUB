import { describe, expect, it } from 'vitest'
import { countText, looseFiles, photosBefore, resultText, sizeText, totalSize } from './photoCleanup'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const HOUR = 3600 * 1000
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const path = (day, n) => `${day}/${uuid(n)}.jpg`
const file = (hoursOld, size = 1000) => ({ size, createdAt: new Date(NOW - hoursOld * HOUR).toISOString() })

describe('"Delete old photos…" (plan 9S, K313)', () => {
  it('only the photos dated before the day, never that day; the folder does not count', () => {
    const photos = [
      { id: 1, receipt_date: '2026-09-30', path: path('2026-11-05', 1) },
      { id: 2, receipt_date: '2026-10-01', path: path('2026-09-01', 2) },
    ]
    expect(photosBefore(photos, '2026-10-01').map((p) => p.id)).toEqual([1])
    expect(photosBefore(photos, '')).toEqual([])
  })

  it('sizes; one that is not known hides the size, never a guess', () => {
    const files = new Map([['a', { size: 1500000 }], ['b', { size: 500000 }], ['c', { size: null }]])
    expect(countText(2, totalSize(['a', 'b'], files))).toBe('2 photos · 2.0 MB')
    expect(countText(2, totalSize(['a', 'c'], files))).toBe('2 photos')
    expect(countText(1, totalSize(['gone'], files))).toBe('1 photo')
    expect(countText(1, totalSize(['a'], null))).toBe('1 photo')
    expect([sizeText(0), sizeText(200), sizeText(850000), sizeText(1.2e9)]).toEqual(['0 KB', '1 KB', '850 KB', '1.2 GB'])
  })

  it('leftover files: no photo, older than 24 hours, one of the app, not waiting for Undo', () => {
    const files = new Map([
      [path('2026-10-01', 1), file(48)], // a photo's
      [path('2026-10-01', 2), file(48)], // left over
      [path('2026-12-23', 3), file(1)], // an hour old
      [path('2026-10-01', 4), file(48)], // Undo may bring it back
      [path('2026-10-01', 5), { size: 1, createdAt: null }], // age not known
      ['notes.txt', file(48)],
      ['2026-10-01/list.pdf', file(48)],
    ])
    expect(looseFiles(files, [{ path: path('2026-10-01', 1) }], { now: NOW, keep: new Set([path('2026-10-01', 4)]) })).toEqual([path('2026-10-01', 2)])
  })

  it('says what was done, and how far it got', () => {
    expect(resultText({ asked: 12, deleted: 12 })).toBe('12 photos deleted.')
    expect(resultText({ asked: 1, deleted: 1, loose: 2 })).toBe('1 photo deleted. 2 leftover files removed.')
    expect(resultText({ asked: 120, deleted: 50, stopped: true })).toBe('Interrupted: 50 of 120 photos deleted. Run it again to delete the rest.')
    expect(resultText({ asked: 120, deleted: 50, stopped: true, sure: false })).toBe('Interrupted: at least 50 of 120 photos deleted. Run it again to delete the rest.')
    expect(resultText({ asked: 3, deleted: 3, stopped: true })).toBe('3 photos deleted. Some of their files are still there. Run it again to remove them.')
    expect(resultText({ asked: 3, deleted: 3, loose: null })).toBe('3 photos deleted. Leftover files were not removed: not everything could be checked. Run it again later.')
    expect(resultText({ asked: 0, deleted: 0, loose: 4 })).toBe('4 leftover files removed.')
  })
})
