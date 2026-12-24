import { useState } from 'react'
import { X } from 'lucide-react'
import { PhotoPicker, PhotoThumb, PhotoViewer } from '../grocery/ReceiptPhoto'

// "Receipt (optional)" of a MONEY form: "Add an expense" (plan 9S, K312) and
// "Edit expense" on a single one (plan 9T, K323). `photos`: what
// hooks/useFormPhotos.js gives; `date`: the day typed in the form; `note`: a
// line under the title.
export function FormPhotos({ photos, date, busy = false, note = '' }) {
  const [viewing, setViewing] = useState(null) // a photo of this form, shown large
  return (
    <div role="group" aria-label="Receipt (optional)" className="space-y-2">
      {viewing && <PhotoViewer photo={viewing} onClose={() => setViewing(null)} />}
      <p className="text-[10px] font-bold uppercase text-[var(--color-text-muted)]">Receipt (optional)</p>
      {note && <p className="text-[11px] text-[var(--color-text-muted)]">{note}</p>}
      <div className="flex items-center gap-2 flex-wrap">
        {photos.photos.map((photo) => (
          <div key={photo.id} className="flex items-center">
            <PhotoThumb photo={photo} onOpen={setViewing} />
            <button
              type="button"
              onClick={() => photos.remove(photo)}
              disabled={busy}
              aria-label="Remove this receipt photo"
              className="w-9 h-9 flex items-center justify-center text-[var(--color-icon-muted)] hover:text-rose-400 disabled:opacity-40"
            >
              <X size={14} />
            </button>
          </div>
        ))}
        <PhotoPicker onFile={(file) => photos.add(file, date)} disabled={busy || photos.uploading} />
      </div>
      {photos.uploading && <p className="text-[11px] text-[var(--color-text-muted)]">Uploading…</p>}
    </div>
  )
}
