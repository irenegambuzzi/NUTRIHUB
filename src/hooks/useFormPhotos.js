import { useRef, useState } from 'react'
import { addReceiptPhoto, deleteReceiptPhotos } from './useReceiptPhotos'

// The receipt photos of a form that isn't saved yet (MONEY "Add an expense",
// plan 9S K312): uploaded when they are chosen, linked to the purchase when
// it is saved, deleted again (with Undo) when the form is cancelled. A
// form left open when the app closes leaves them in SHOP, Receipts, on
// their day.
export function useFormPhotos() {
  const [photos, setPhotos] = useState([])
  const [uploading, setUploading] = useState(false)
  const cancelled = useRef(false)

  const add = async (file, date) => {
    setUploading(true)
    const { data } = await addReceiptPhoto(file, date)
    setUploading(false)
    if (!data) return
    // Cancelled while it was uploading: it goes like the others.
    if (cancelled.current) await deleteReceiptPhotos([data])
    else setPhotos((all) => [...all, data])
  }

  const remove = (photo) =>
    deleteReceiptPhotos([photo], {
      onRemoved: () => setPhotos((all) => all.filter((p) => p.id !== photo.id)),
      onRestored: () => setPhotos((all) => [...all.filter((p) => p.id !== photo.id), photo]),
    })

  // A Save that seemed to fail may have been saved after all: a photo that
  // belongs to a purchase by now stays with it.
  const discard = () => {
    cancelled.current = true
    if (photos.length) deleteReceiptPhotos(photos, { unlinkedOnly: true })
  }

  return { photos, uploading, add, remove, discard }
}
