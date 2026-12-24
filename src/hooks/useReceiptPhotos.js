import { useCallback } from 'react'
import { supabase } from '../lib/supabaseClient'
import { attempt, deleteWithUndo, followUp, inSteps, must } from '../lib/db'
import { showToast } from '../lib/feedback'
import { receiptPhotoStore } from '../lib/stores'
import { photoPath, removeFiles, shrinkImage, uploadFile } from '../lib/receipts'
import { holdFiles, inTurn, moneyTripsOf, refreshPhotos } from './purchasePhotos'

const goneText = (error) => (error?.code === '23503' ? 'This purchase was undone meanwhile (on another device?) — the photo was not added.' : undefined)

// Uploads the file, then records it for that shopping day (and confirmed
// purchase, if given). If recording fails, the row (it may have been saved
// after all) and then the uploaded file are removed again.
export const addReceiptPhoto = (file, date, tripId = null) =>
  attempt(
    () =>
      inSteps(async (onFail) => {
        const ready = await shrinkImage(file)
        const path = photoPath(date, ready.type, ready.name)
        const id = crypto.randomUUID()
        let sent = false
        onFail(async () => {
          if (sent) must(await supabase.from('receipt_photos').delete().eq('id', id))
          await removeFiles([path])
        })
        await uploadFile(path, ready)
        const insert = async () => {
          sent = true
          return must(
            await supabase
              .from('receipt_photos')
              .insert([{ id, receipt_date: date, trip_id: tripId, path, content_type: ready.type || null, file_name: file.name || null }])
              .select()
              .single()
          )
        }
        const row = await (tripId ? inTurn(tripId, insert) : insert())
        if (receiptPhotoStore.isStarted()) receiptPhotoStore.upsertLocal([row])
        return row
      }),
    { retry: false, onFail: refreshPhotos, messageOf: goneText }
  )

// The rows of deleted photos put back. When the purchase is gone meanwhile, a
// photo of a SHOP purchase comes back on its day alone; one of a MONEY
// purchase (`money`: their ids) goes with it (plan 9T, K320). → those.
async function restoreRows(rows, money) {
  const lost = []
  for (const row of rows) {
    const { error } = await supabase.from('receipt_photos').upsert(row)
    if (!error) continue
    if (error.code !== '23503') throw error
    if (money.has(row.trip_id)) lost.push(row)
    else must(await supabase.from('receipt_photos').upsert({ ...row, trip_id: null }))
  }
  return lost
}

// One or more photos deleted at once with one Undo; the files themselves go
// only after Undo is no longer offered. Nothing but the photos changes.
export function deleteReceiptPhotos(photos) {
  const files = holdFiles(photos)
  return deleteWithUndo({
    message: ({ rows }) => (rows.length === 0 ? null : rows.length === 1 ? 'Receipt photo deleted' : `${rows.length} receipt photos deleted`),
    remove: async () => {
      try {
        const money = await moneyTripsOf(photos.map((p) => p.trip_id))
        const rows = must(await supabase.from('receipt_photos').delete().in('id', photos.map((p) => p.id)).select())
        if (receiptPhotoStore.isStarted()) receiptPhotoStore.removeLocal(rows.map((r) => r.id))
        if (rows.length) files.start()
        else files.letGo()
        return { rows, money }
      } catch (error) {
        files.letGo()
        throw error
      }
    },
    restore: async ({ rows, money }) => {
      files.stop()
      const lost = await restoreRows(rows, money)
      if (lost.length) {
        showToast({ message: `The receipt photo${lost.length === 1 ? ' was' : 's were'} not brought back: the purchase was undone meanwhile.`, tone: 'error' })
        await files.drop()
      } else files.letGo()
      await refreshPhotos()
    },
    onFail: refreshPhotos,
  })
}

const deletePhoto = (photo) => deleteReceiptPhotos([photo])

// Receipt photos: adding (camera or file), replacing and deleting them.
export function useReceiptPhotos() {
  const { rows: photos, loaded } = receiptPhotoStore.useRows()

  // A new file for the same photo; the old file goes once it's replaced. If it
  // fails, the row gets its old file back (it may have been changed after all)
  // before the new file is removed.
  const replacePhoto = useCallback(
    async (photo, file) => {
      const result = await attempt(
        () =>
          inSteps(async (onFail) => {
            const ready = await shrinkImage(file)
            const path = photoPath(photo.receipt_date, ready.type, ready.name)
            let sent = false
            onFail(async () => {
              if (sent) must(await supabase.from('receipt_photos').update({ path: photo.path, content_type: photo.content_type ?? null, file_name: photo.file_name ?? null }).eq('id', photo.id))
              await removeFiles([path])
            })
            await uploadFile(path, ready)
            sent = true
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
