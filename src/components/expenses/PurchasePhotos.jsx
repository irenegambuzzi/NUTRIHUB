import { useState } from 'react'
import { Camera } from 'lucide-react'
import { PhotoPicker, PhotoThumb, PhotoViewer } from '../grocery/ReceiptPhoto'
import { cn } from '../../lib/cn'

// The receipt photos of a purchase in MONEY (plan 9S, K312): open one large,
// add, replace, delete. Those of a SHOP purchase are the ones SHOP → Receipts
// shows; those of a purchase made in MONEY are only here (plan 9T, K319,
// K322). Not here: "Change day" (the purchase's date is in "Change purchase
// ▾") and "Check prices" (SHOP → Receipts). Photos never change an expense, a price or
// stock.
//   photos      this purchase's photos
//   addPhoto(file) → adds one to the purchase; null: only shown (the
//                purchase itself isn't loaded)
//   replacePhoto(photo, file), deletePhoto(photo)
export function PurchasePhotos({ photos, addPhoto = null, replacePhoto, deletePhoto }) {
  const [busy, setBusy] = useState(false)
  const [viewing, setViewing] = useState(null) // a photo's id
  const shown = photos.find((p) => p.id === viewing)

  const add = async (file) => {
    setBusy(true)
    await addPhoto(file)
    setBusy(false)
  }

  return (
    <div role="group" aria-label="Receipt photos" className="mt-2">
      <p className="text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Receipt photos</p>
      <div className="flex items-center gap-2 overflow-x-auto">
        {photos.map((photo) => (
          <PhotoThumb key={photo.id} photo={photo} onOpen={() => setViewing(photo.id)} />
        ))}
        {addPhoto && <PhotoPicker compact onFile={add} disabled={busy} />}
        {busy && <p className="text-[11px] text-[var(--color-text-muted)]">Uploading…</p>}
      </div>
      {shown && (
        <PhotoViewer
          photo={shown}
          onClose={() => setViewing(null)}
          onReplace={replacePhoto}
          onDelete={(photo) => {
            setViewing(null)
            return deletePhoto(photo)
          }}
        />
      )}
    </div>
  )
}

const photoCountLabel = (count) => `${count} receipt photo${count === 1 ? '' : 's'}`

// The small camera with the number of photos, on a closed purchase row
// (nothing without photos).
export function PhotoCount({ count }) {
  if (!count) return null
  return (
    <span aria-label={photoCountLabel(count)} title={photoCountLabel(count)} className="shrink-0 inline-flex items-center gap-0.5 text-[10px] text-[var(--color-text-muted)]">
      <Camera size={11} /> {count}
    </span>
  )
}

// The same as a button, for a purchase shown as one plain expense row (Sort
// by): it opens and closes the photos under the row.
export function PhotoCountButton({ count, open, onToggle }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={count ? photoCountLabel(count) : 'Receipt photos'}
      title="Receipt photos"
      className={cn('w-9 h-9 flex items-center justify-center gap-0.5 text-[10px] transition', open ? 'text-[var(--color-primary)]' : 'text-[var(--color-icon-muted)] hover:text-[var(--color-primary)]')}
    >
      <Camera size={13} /> {count > 0 && count}
    </button>
  )
}
