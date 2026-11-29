// Topview Director 09-04 (D-05, D-13): the scene template thumbnail, the current view through the active camera.
// Same input as StudioSession's private cover capture (coverFrameInput), built from public session fields only, so
// StudioSession.ts is not edited. captureFrame (not previewFrame) is the call the capsule view wraps, so real
// characters show. No camera, or any failure -> null: the template is then saved without a thumbnail.
import { widthFromAspectHeight } from '../contract/aspectRatio'
import { cameraNumericAspect } from '../contract/cameraAspect'
import type { DirectorDocument } from '../contract/types'
import type { DirectorEngine } from '../engine/DirectorEngine'
import type { UserKeys } from '../evaluate/curves/KeyframeTrack'

const HEIGHT = 216

/** The part of StudioSession the thumbnail reads. */
export interface TemplateThumbSession {
  readonly engine: Pick<DirectorEngine, 'captureFrame' | 'currentFrame' | 'viewportAspect'>
  readonly docModel: { readonly snapshot: DirectorDocument | null }
  readonly editor: { readonly activeCameraId: string | null; readonly chainCameraMotion: boolean }
  readonly userKeys: UserKeys
  readonly userKeysEnabled: boolean
}

/** The camera the thumbnail is taken from: the active camera, else the active shot camera; null without one. */
export function templateThumbCamera(session: TemplateThumbSession): string | null {
  const doc = session.docModel.snapshot
  const cameraId = session.editor.activeCameraId || doc?.content.activeShotCameraNodeId
  const cam = doc?.content.nodes.find((n) => n.id === cameraId && n.type === 'camera')
  return cam ? cam.id : null
}

export async function captureTemplateThumb(session: TemplateThumbSession): Promise<Blob | null> {
  const doc = session.docModel.snapshot
  const cameraId = templateThumbCamera(session)
  const cam = doc?.content.nodes.find((n) => n.id === cameraId)
  if (!doc || !cam) return null
  try {
    return await new Promise<Blob | null>((resolve) => {
      session.engine
        .captureFrame({
          cameraId: cam.id,
          label: 'template',
          width: widthFromAspectHeight(HEIGHT, cameraNumericAspect(cam.camera, doc.content.aspectRatio, session.engine.viewportAspect())),
          height: HEIGHT,
          frame: session.engine.currentFrame,
          userKeys: session.userKeys,
          userKeysEnabled: session.userKeysEnabled,
          chainCameraMotion: session.editor.chainCameraMotion,
          onExport: async (blob) => resolve(blob),
        })
        .then(() => resolve(null), () => resolve(null))
    })
  } catch {
    return null
  }
}
