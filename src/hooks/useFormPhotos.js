import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { attempt, inSteps, must } from '../lib/db'
import { dismissToast, showToast } from '../lib/feedback'
import { photoPath, removeFiles, shrinkImage, uploadFile } from '../lib/receipts'
import { dropFiles, givePhotos, holdFiles, keepFiles, letFilesGo, photoRows, photosText } from './purchasePhotos'

// The receipt photos of a MONEY form that isn't saved yet: "Add an expense",
// and "Edit expense" on a single one (plan 9T, K320, K323). Only their files
// are uploaded when they are chosen; the rows are made with the purchase
// (`tripId`: its id, made once per form), never before it. However the form is
// left without saving (Cancel, ×, another page), the files go again; the app
// closed in between leaves files only, which "Delete old photos…" removes.
// `expenseId`: the expense being edited.
export function useFormPhotos({ tripId, expenseId = null }) {
  const [photos, setPhotos] = useState([])
  const [uploading, setUploading] = useState(false)
  // What the clean-up when the form goes needs to know. `tried`: the day of a
  // Save that failed; it may have been saved after all.
  const form = useRef({ open: true, saving: false, tried: null, list: [], removed: [] })

  const show = useCallback((list) => {
    form.current.list = list
    setPhotos(list)
  }, [])

  // Photos that aren't wanted any more. After a failed Save they may be on
  // the purchase: the row goes first, and without that the file stays too.
  const discard = useCallback(async (unwanted) => {
    if (!unwanted.length) return
    try {
      if (form.current.tried) must(await supabase.from('receipt_photos').delete().in('id', unwanted.map((p) => p.id)))
    } catch (error) {
      return console.error(error)
    }
    await dropFiles(unwanted)
  }, [])

  // The form is gone and isn't saved: its photos go, unless the Save that
  // seemed to fail made the purchase after all: then they are on it.
  const leave = useCallback(async () => {
    const { list, removed } = form.current
    Object.assign(form.current, { list: [], removed: [] })
    for (const { toast, files, photo } of removed) {
      dismissToast(toast)
      files.stop()
      await discard([photo])
    }
    if (!list.length) return
    if (!form.current.tried) return discard(list)
    const state = await givePhotos(tripId, photoRows(list, tripId, form.current.tried), { expenseId })
    if (state === 'gone') return dropFiles(list)
    letFilesGo(list)
    if (state === 'back') showToast({ message: `That expense was saved after all — its ${photosText(list.length)} ${list.length === 1 ? 'is' : 'are'} on it.` })
  }, [discard, tripId, expenseId])

  const setOpen = useCallback(
    (open) => {
      form.current.open = open
      if (!open && !form.current.saving) leave()
    },
    [leave]
  )
  useEffect(() => {
    setOpen(true)
    return () => setOpen(false)
  }, [setOpen])

  const add = async (file, date) => {
    setUploading(true)
    const { data } = await attempt(
      () =>
        inSteps(async (onFail) => {
          const ready = await shrinkImage(file)
          const path = photoPath(date, ready.type, ready.name)
          onFail(() => removeFiles([path]))
          await uploadFile(path, ready)
          return { id: crypto.randomUUID(), path, content_type: ready.type || null, file_name: file.name || null, receipt_date: date }
        }),
      { retry: false }
    )
    setUploading(false)
    if (!data) return
    keepFiles([data])
    // The form was left while it was uploading: it goes like the others.
    if (form.current.open) show([...form.current.list, data])
    else await discard([data])
  }

  // Off the form, with Undo for as long as the form is open.
  const remove = (photo) => {
    show(form.current.list.filter((p) => p.id !== photo.id))
    const files = holdFiles([photo])
    const settled = () => {
      form.current.removed = form.current.removed.filter((r) => r.photo.id !== photo.id)
    }
    const toast = showToast({
      message: 'Receipt photo removed',
      action: {
        label: 'Undo',
        onClick: () => {
          files.stop()
          settled()
          show([...form.current.list, photo])
        },
      },
    })
    form.current.removed = [...form.current.removed, { photo, files, toast }]
    files.start(() => {
      settled()
      return discard([photo])
    })
  }

  // Runs a Save dated `date` with the form's photos: `fn(list)` → { error }.
  // Saved: the photos belong to what was saved from now on.
  const saving = async (date, fn) => {
    form.current.saving = true
    const result = await fn(form.current.list)
    form.current.saving = false
    if (result.error) form.current.tried = date
    else {
      letFilesGo(form.current.list)
      show([])
    }
    if (!form.current.open) await leave()
    return result
  }

  return { photos, uploading, add, remove, saving }
}
