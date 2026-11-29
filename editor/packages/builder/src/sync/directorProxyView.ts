// Topview Director 05.1-03 (D-06): the Studio capsule view. A per-session view setting (in memory, off at every
// open, never written to the document, the editor store or the host) that draws every character as the export's
// proxy figure in its identity colour, through syncProxyFigures on the engine's scene (duck-typed pathGuideHostOf,
// no upstream engine edit). While on it follows the document revision and the engine's `loading` / `frame` events
// (keyed, so a frame with nothing changed costs one check per character and no invalidate).
// Captures never show capsules: captureFrame (upstream still export and the save's cover thumbnail), recordRange
// (upstream video export) and recordSequence (Film recording) are wrapped on the engine INSTANCE while the view is
// on. Each wrapper counts itself in, shows the real characters, awaits the original and counts itself out; the
// capsules return only when the count is back to 0, so overlapping captures are safe. setOn(false) restores them.
import { action, makeObservable, observable, reaction } from 'mobx'
import type * as THREE from 'three'
import type { DirectorDocument } from '../contract/types'
import { pathGuideHostOf } from '../engine/director/pathGuide'
import { syncProxyFigures } from '../headless/proxyFigures'

const CAPTURE_METHODS = ['captureFrame', 'recordRange', 'recordSequence'] as const
type CaptureMethod = (typeof CAPTURE_METHODS)[number]
type AnyFn = (...args: unknown[]) => unknown

/** The part of StudioSession the view reads (a fake in the unit test). */
export interface ProxyViewSession {
  readonly engine: object
  readonly docModel: { readonly snapshot: DirectorDocument | null; readonly revision: number }
}

interface EventSource {
  on(event: string, fn: (payload: unknown) => void): () => void
}

export class DirectorProxyView {
  on = false
  private capturing = 0
  private disposers: Array<() => void> = []
  private originals = new Map<CaptureMethod, { fn: AnyFn; own: boolean }>()

  constructor(private readonly session: ProxyViewSession) {
    makeObservable(this, { on: observable, setOn: action })
  }

  setOn(on: boolean): void {
    if (on === this.on) return
    this.on = on
    if (on) {
      this.wrapCaptures()
      this.disposers.push(reaction(() => this.session.docModel.revision, () => this.sync()))
      const events = this.session.engine as Partial<EventSource>
      if (typeof events.on === 'function') {
        this.disposers.push(events.on.call(this.session.engine, 'loading', () => this.sync()))
        this.disposers.push(events.on.call(this.session.engine, 'frame', () => this.sync()))
      }
    } else {
      for (const dispose of this.disposers.splice(0)) dispose()
      this.unwrapCaptures()
    }
    this.sync()
  }

  private sync(): void {
    const host = pathGuideHostOf(this.session.engine)
    if (!host) return
    const result = syncProxyFigures(
      host.scene as unknown as THREE.Object3D,
      this.session.docModel.snapshot,
      this.on && this.capturing === 0,
    )
    if (result.changed) host.invalidate()
  }

  private wrapCaptures(): void {
    const engine = this.session.engine as Record<string, unknown>
    for (const name of CAPTURE_METHODS) {
      const original = engine[name]
      if (typeof original !== 'function') continue
      this.originals.set(name, { fn: original as AnyFn, own: Object.prototype.hasOwnProperty.call(engine, name) })
      engine[name] = async (...args: unknown[]): Promise<unknown> => {
        this.capturing += 1
        this.sync()
        try {
          return await (original as AnyFn).apply(engine, args)
        } finally {
          this.capturing -= 1
          if (this.capturing === 0) this.sync()
        }
      }
    }
  }

  private unwrapCaptures(): void {
    const engine = this.session.engine as Record<string, unknown>
    for (const [name, { fn, own }] of this.originals) {
      if (own) engine[name] = fn
      else delete engine[name]
    }
    this.originals.clear()
  }
}
