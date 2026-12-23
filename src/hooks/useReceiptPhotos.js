import { useCallback } from 'react'
import { supabase } from '../lib/supabaseClient'
import { attempt, deleteWithUndo, followUp, inSteps, must } from '../lib/db'
import { receiptPhotoStore } from '../lib/stores'
import { photoPath, removeFiles, shrinkImage, uploadFile } from '../lib/receipts'
import { TOAST_WITH_ACTION_MS } from '../lib/feedback'

// How long a deleted photo's file is kept, so Undo can bring it back: a
// little longer than the Undo toast stays.
const KEEP_FOR_UNDO = TOAST_WITH_ACTION_MS + 2000

// The files of photos deleted here a moment ago, which Undo may still bring
// back: "Delete old photos…" (hooks/photoCleanup.js) leaves them alone.
export const filesKeptForUndo = new Set()

const refreshPhotos = () => (receiptPhotoStore.isStarted() ? receiptPhotoStore.refresh() : null)

// Uploads the file, then records it for that shopping day (and confirmed
// purchase, if given). If recording fails, the uploaded file is removed
// again.
export const addReceiptPhoto = (file, date, tripId = null) =>
  attempt(
    () =>
      inSteps(async (onFail) => {
        const ready = await shrinkImage(file)
        const path = photoPath(date, ready.type, ready.name)
        await uploadFile(path, ready)
        onFail(() => removeFiles([path]))
        const row = must(
          await supabase
            .from('receipt_photos')
            .insert([{ receipt_date: date, trip_id: tripId, path, content_type: ready.type || null, file_name: file.name || null }])
            .select()
            .single()
        )
        if (receiptPhotoStore.isStarted()) receiptPhotoStore.upsertLocal([row])
        return row
      }),
    { retry: false, onFail: refreshPhotos }
  )

// The rows of deleted photos put back. A purchase undone meanwhile is gone:
// its photo then comes back on its day alone, as "Undo purchase" leaves it.
async function restoreRows(rows) {
  for (const row of rows) {
    const { error } = await supabase.from('receipt_photos').upsert(row)
    if (!error) continue
    if (error.code !== '23503') throw error
    must(await supabase.from('receipt_photos').upsert({ ...row, trip_id: null }))
  }
}

// One or more photos deleted at once with one Undo; the files themselves go
// only after Undo is no longer offered. Nothing but the photos changes.
//   unlinkedOnly  a photo that belongs to a purchase meanwhile stays
//   onRemoved()   once they are deleted (also by the toast's Retry)
//   onRestored()  once Undo has brought them back
export function deleteReceiptPhotos(photos, { unlinkedOnly = false, onRemoved, onRestored } = {}) {
  let undone = false
  const keep = (rows) => rows.forEach((row) => filesKeptForUndo.add(row.path))
  const letGo = (rows) => rows.forEach((row) => filesKeptForUndo.delete(row.path))
  return deleteWithUndo({
    message: (rows) => (rows.length === 0 ? null : rows.length === 1 ? 'Receipt photo deleted' : `${rows.length} receipt photos deleted`),
    remove: async () => {
      keep(photos)
      try {
        let query = supabase.from('receipt_photos').delete().in('id', photos.map((p) => p.id))
        if (unlinkedOnly) query = query.is('trip_id', null)
        const rows = must(await query.select())
        if (receiptPhotoStore.isStarted()) receiptPhotoStore.removeLocal(rows.map((r) => r.id))
        setTimeout(async () => {
          if (!undone && rows.length) await followUp(rows.length === 1 ? 'the deleted photo file' : 'the deleted photo files', () => removeFiles(rows.map((r) => r.path)))
          letGo(photos)
        }, KEEP_FOR_UNDO)
        onRemoved?.()
        return rows
      } catch (error) {
        letGo(photos)
        throw error
      }
    },
    restore: async (rows) => {
      undone = true
      await restoreRows(rows)
      await refreshPhotos()
      onRestored?.()
    },
    onFail: refreshPhotos,
  })
}

const deletePhoto = (photo) => deleteReceiptPhotos([photo])

// Receipt photos: adding (camera or file), replacing and deleting them.
export function useReceiptPhotos() {
  const { rows: photos, loaded } = receiptPhotoStore.useRows()

  // A new file for the same photo; the old file goes once it's replaced.
  const replacePhoto = useCallback(
    async (photo, file) => {
      const result = await attempt(
        () =>
          inSteps(async (onFail) => {
            const ready = await shrinkImage(file)
            const path = photoPath(photo.receipt_date, ready.type, ready.name)
            await uploadFile(path, ready)
            onFail(() => removeFiles([path]))
            const row = must(
              await supabase
                .from('receipt_photos')
                .update({ path, content_type: ready.type || null, file_name: file.name || null, parsed: null, parsed_at: null, updated_at: new Date().toISOString() })
                .eq('id', photo.id)
                .select()
                .single()
            )
            receiptPhotoStore.upsertLocal([row])
            return row
          }),
        { retry: false, onFail: receiptPhotoStore.refresh }
      )
      if (!result.error) await followUp('the old photo file', () => removeFiles([photo.path]))
      return result
    },
    []
  )

  // Moves a photo to another shopping day.
  const movePhoto = useCallback(
    (photo, date) =>
      attempt(
        async () => {
          const row = must(await supabase.from('receipt_photos').update({ receipt_date: date, updated_at: new Date().toISOString() }).eq('id', photo.id).select().single())
          receiptPhotoStore.upsertLocal([row])
        },
        { onFail: receiptPhotoStore.refresh }
      ),
    []
  )

  return { photos, loaded, addPhoto: addReceiptPhoto, replacePhoto, movePhoto, deletePhoto }
}
