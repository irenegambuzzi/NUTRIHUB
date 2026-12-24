import { useEffect, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { DateField } from '../ui/DateField'
import { Label } from '../ui/Field'
import { confirmDialog, toastLoadError } from '../../lib/feedback'
import { formatTypedDate } from '../../lib/dateInput'
import { countText, pathsOf, photosBefore, resultText, totalSize } from '../../lib/photoCleanup'
import { deleteOldPhotos, readPhotosAndFiles, refusedOffline } from '../../hooks/photoCleanup'

// "Delete old photos…" (plan 9S, K313) in SHOP → Receipts and in MONEY →
// Expenses, each only for its own photos (plan 9T, K321; `part`: 'shop' or
// 'money'): every photo of that part dated before a chosen day, with how many there are and how large, read from the
// database and Storage when the panel opens (never from the list on screen).
// It can't be undone, so it is confirmed; expenses, prices and stock stay.
// The total of ALL photos is shown too: both parts share one storage limit.
export function DeleteOldPhotos({ part }) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <button type="button" onClick={() => !refusedOffline() && setOpen(true)} className="min-h-9 inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--color-text-muted)] hover:text-rose-400">
        <Trash2 size={12} /> Delete old photos…
      </button>
    )
  }
  return <Panel part={part} onClose={() => setOpen(false)} />
}

function Panel({ part, onClose }) {
  const name = part === 'money' ? 'MONEY' : 'SHOP'
  const other = part === 'money' ? 'SHOP' : 'MONEY'
  const [seen, setSeen] = useState(null) // { photos, all, files, loose }
  const [date, setDate] = useState('')
  const [dateOk, setDateOk] = useState(true)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [round, setRound] = useState(0) // read again after deleting

  useEffect(() => {
    let alive = true
    readPhotosAndFiles(part).then(
      (read) => alive && setSeen(read),
      (error) => {
        if (!alive) return
        toastLoadError(error, () => alive && setRound((n) => n + 1), 'photoCleanup')
      }
    )
    return () => {
      alive = false
    }
  }, [part, round])

  const old = seen && dateOk ? photosBefore(seen.photos, date) : []
  const day = formatTypedDate(date)
  const oldText = seen && countText(old.length, totalSize(pathsOf(old), seen.files))
  const looseText = seen && countText(seen.loose.length, totalSize(seen.loose, seen.files), 'leftover file')

  const run = async (photos, question) => {
    if (busy || refusedOffline()) return
    if (!(await confirmDialog(question))) return
    setBusy(true)
    setResult('')
    const done = await deleteOldPhotos({ photos, date })
    setBusy(false)
    if (!done) return
    setResult(resultText(done))
    setSeen(null)
    setRound((n) => n + 1)
  }
  const deletePhotos = () =>
    run(old, {
      title: `Delete ${old.length} old ${name} photo${old.length === 1 ? '' : 's'}?`,
      message: [
        `${oldText}: every receipt photo of a ${name} purchase${part === 'money' ? '' : ', or without a purchase,'} dated before ${day}. This can't be undone.`,
        `The photos of ${other} purchases, and all expenses, prices and stock stay as they are.`,
        ...(seen.loose.length ? [`${looseText} of photos deleted earlier ${seen.loose.length === 1 ? 'goes' : 'go'} too.`] : []),
      ],
      confirmLabel: 'Delete photos',
    })
  const deleteLoose = () =>
    run([], {
      title: 'Remove leftover files?',
      message: `${looseText} of photos deleted earlier. No receipt photo uses ${seen.loose.length === 1 ? 'it' : 'them'}. This can't be undone.`,
      confirmLabel: 'Remove files',
    })

  return (
    <Card className="w-full rounded-3xl space-y-2" role="group" aria-label="Delete old photos">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-[var(--color-primary)] uppercase">Delete old {name} photos</p>
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="w-9 h-9 flex items-center justify-center text-[var(--color-icon-muted)] hover:text-[var(--color-text)] disabled:opacity-40">
          <X size={16} />
        </button>
      </div>
      <p className="text-xs text-[var(--color-text-soft)]">{seen ? `${name} photos now: ${countText(seen.photos.length, totalSize(pathsOf(seen.photos), seen.files))}` : 'Counting the photos…'}</p>
      {seen && <p className="text-[11px] text-[var(--color-text-muted)]">{`SHOP and MONEY together: ${countText(seen.all.length, totalSize(pathsOf(seen.all), seen.files))} (one shared storage limit)`}</p>}
      {seen && !seen.files && <p className="text-[11px] text-[var(--color-text-muted)]">The sizes can't be read now.</p>}
      <div>
        <Label>Delete photos dated before</Label>
        <DateField label="Delete photos dated before" value={date} onChange={setDate} onValidity={setDateOk} />
      </div>
      {seen && date && dateOk && (
        <>
          <p className="text-xs text-[var(--color-text)]">{old.length ? `Before ${day}: ${oldText}` : `No ${name} photos before ${day}.`}</p>
          {old.length > 0 && (
            <Button type="button" variant="ghost" onClick={deletePhotos} disabled={busy} className="w-full text-rose-300">
              <Trash2 size={14} /> {busy ? 'Deleting…' : `Delete ${old.length} photo${old.length === 1 ? '' : 's'}`}
            </Button>
          )}
          {old.length === 0 && seen.loose.length > 0 && (
            <button type="button" onClick={deleteLoose} disabled={busy} className="min-h-9 text-[11px] font-bold text-[var(--color-text-muted)] disabled:opacity-40">
              {busy ? 'Removing…' : `Remove leftover files (${looseText})`}
            </button>
          )}
        </>
      )}
      {result && (
        <p role="status" className="text-xs text-[var(--color-text)]">
          {result}
        </p>
      )}
    </Card>
  )
}
