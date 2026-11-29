// Topview Director: bind a reference picture to a cast member by dropping an image (or choosing one) (D-07).
//   offer(nodeId, file) -> invalid type / size: inline error, nothing sent
//   offerInbox(nodeId, name) -> pending as well (08-05: a thumbnail dragged from the inbox strip; the route checks it)
//                       -> pending: the row asks for a one-line description (1..200 characters)
//   confirm(text)       -> save (Pitfall 1: the CLI reads the store), `director ref` through the host (the file, or
//                          the inbox image by name: directorBindInbox; the inbox file stays), then wait
//                          until the normal project reload brings the new binding back (max 15 s)
// The row's drop target is disabled while saving and until that reload lands. Drafts have no host: no drop target.
import { useEffect, useRef, useState } from 'react'
import { useDirector } from '../../../bridge/DirectorContext'
import type { DirectorDocument } from '../../../contract/types'
import { directorHostOf, directorInboxOf } from '../../../host/directorHost'

export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024
const TYPES = ['image/png', 'image/jpeg', 'image/webp']
const EXTENSIONS = /\.(png|jpe?g|webp)$/i
const RELOAD_TIMEOUT_MS = 15_000

/** Studio-side check before anything is sent; the route checks the bytes again. */
export function referenceFileError(file: { name: string; type: string; size: number }): 'type' | 'size' | null {
  if (!(TYPES.includes(file.type) || (!file.type && EXTENSIONS.test(file.name)))) return 'type'
  if (file.size <= 0 || file.size > MAX_REFERENCE_BYTES) return 'size'
  return null
}

/** One line, 1..200 characters after trimming (edits.ts reference rule). */
export function descriptionError(text: string): 'empty' | 'long' | 'lines' | null {
  const value = text.trim()
  if (!value) return 'empty'
  if (/[\r\n]/.test(value)) return 'lines'
  if (value.length > 200) return 'long'
  return null
}

type Binding = { file?: unknown; description?: unknown }

function bindingOf(doc: DirectorDocument | null, nodeId: string): Binding | null {
  const node = doc?.content.nodes.find((n) => n.id === nodeId) as { director?: { reference?: Binding } } | undefined
  return node?.director?.reference ?? null
}

const keyOf = (ref: Binding | null): string | null => (ref ? JSON.stringify([ref.file, ref.description]) : null)

export interface RefDropRow {
  pending: { name: string } | null
  busy: boolean
  error: { key: string; detail?: string } | null
}

export function useRefDrop() {
  const { adapter, session, useStore } = useDirector()
  const host = directorHostOf(adapter)
  const inbox = directorInboxOf(adapter)
  const doc = useStore((s) => s.doc)
  const [pending, setPending] = useState<{ nodeId: string; file: File } | { nodeId: string; inbox: string } | null>(null)
  const [busy, setBusy] = useState<{ nodeId: string; description: string; before: string | null } | null>(null)
  const [errors, setErrors] = useState<Record<string, { key: string; detail?: string }>>({})
  const mounted = useRef(true)
  useEffect(() => () => {
    mounted.current = false
  }, [])

  const setError = (nodeId: string, error: { key: string; detail?: string } | null) =>
    setErrors((all) => {
      const next = { ...all }
      if (error) next[nodeId] = error
      else delete next[nodeId]
      return next
    })

  // the binding is back once the reloaded document carries a changed binding with the new description
  useEffect(() => {
    if (!busy || !doc) return
    const ref = bindingOf(doc, busy.nodeId)
    if (ref?.description === busy.description && keyOf(ref) !== busy.before) setBusy(null)
  }, [busy, doc])

  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setBusy(null), RELOAD_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [busy])

  const offer = (nodeId: string, file: File | null | undefined) => {
    if (!host || busy || !file) return
    const problem = referenceFileError(file)
    if (problem) {
      setPending(null)
      setError(nodeId, { key: problem === 'type' ? 'director.scene.refType' : 'director.scene.refSize' })
      return
    }
    setError(nodeId, null)
    setPending({ nodeId, file })
  }

  const offerInbox = (nodeId: string, name: string) => {
    if (!host || !inbox || busy || !name) return
    setError(nodeId, null)
    setPending({ nodeId, inbox: name })
  }

  const cancel = () => setPending(null)

  const confirm = async (text: string) => {
    if (!host || !pending || busy) return
    const problem = descriptionError(text)
    const current = pending
    const { nodeId } = current
    if (problem) {
      setError(nodeId, { key: `director.scene.desc.${problem}` })
      return
    }
    const description = text.trim()
    setPending(null)
    setError(nodeId, null)
    setBusy({ nodeId, description, before: keyOf(bindingOf(doc, nodeId)) })
    try {
      const saveError = await session.save({ captureCover: false })
      if (saveError) throw new Error(saveError)
      if ('inbox' in current) {
        if (!inbox) throw new Error('no inbox host')
        await inbox.directorBindInbox(session.draftId, { nodeId, name: current.inbox, description })
      } else {
        await host.directorBindReference(session.draftId, { nodeId, file: current.file, description })
      }
    } catch (error) {
      if (!mounted.current) return
      setBusy(null)
      const coded = error as { code?: unknown; message?: unknown }
      setError(nodeId, {
        key: 'director.scene.refFailed',
        detail: `${typeof coded.code === 'string' ? `${coded.code}: ` : ''}${String(coded.message ?? error)}`,
      })
    }
  }

  const row = (nodeId: string): RefDropRow => ({
    pending: pending?.nodeId === nodeId ? { name: 'inbox' in pending ? pending.inbox : pending.file.name } : null,
    busy: busy?.nodeId === nodeId,
    error: errors[nodeId] ?? null,
  })

  const thumbUrl = (file: string) => (host ? host.directorFileUrl(session.draftId, `references/${file}`) : null)

  return { enabled: host !== null, inbox: host !== null && inbox !== null, anyBusy: busy !== null, offer, offerInbox, cancel, confirm, row, thumbUrl }
}

export type RefDropApi = ReturnType<typeof useRefDrop>
