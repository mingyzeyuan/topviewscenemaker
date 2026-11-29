// Topview Director: headless whitebox video for director export. Renders a list of (frame, camera) pairs into a
// frame-exact H.264 MP4 inside the page (Mediabunny CanvasSource over the offscreen WebGL canvas), captures PNG
// tiles, and joins MP4 clips by packet copy (no re-encode). load(..., { figures: 'proxy' }) draws characters as proxy
// figures (proxyFigures.ts, D-13); the default stays the mannequin. renderStills draws grey plates (D-15): PNGs of the
// set with every character hidden. Editor helpers (floor grid, name sprites) are never drawn.
import {
  ALL_FORMATS,
  BufferSource,
  BufferTarget,
  CanvasSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  canEncodeVideo,
  type InputAudioTrack,
  type InputVideoTrack,
} from 'mediabunny'
import type * as THREE from 'three'
import type { DirectorDocument } from '../contract/types'
import type { FigureMode } from '../evaluate/director/export/figures'
import type { PropMode } from '../evaluate/director/export/exportPlan'
import { FCurveSet } from '../evaluate/curves/FCurveSet'
import { GRID_LAYER } from '../engine/core/Layers'
import { Stage } from '../engine/core/Stage'
import { GRID_NAME } from '../engine/objects/environment'
import { makeOffscreenRenderer, renderExportFrame, type ExportTarget } from '../engine/io/exportShared'
import type { HeadlessRendererOptions } from './index'
import { installClayProps } from './clayProps'
import { installProxyFigures, probeProxyFigures, type ProxyFigureProbe } from './proxyFigures'

export { installProxyFigures, probeProxyFigures, PROXY_GROUP_NAME, type ProxyFigureProbe } from './proxyFigures'
export type { FigureMode } from '../evaluate/director/export/figures'

/** One output frame: the source frame, the camera it is seen through, and (pad frames) the frame whose camera pose is held. */
export interface DirectorVideoFrame {
  frame: number
  cameraNodeId: string
  holdCameraAt?: number
}

/** A PNG still of `frames[index]`; `file` is relative to the export folder. */
export interface DirectorVideoTile {
  index: number
  file: string
  label: string
}

export interface DirectorVideoClip {
  file: string
  width: number
  height: number
  fps: number
  /** bits/s */
  bitrate: number
  keyFrameIntervalSeconds: number
  frames: DirectorVideoFrame[]
  tiles: DirectorVideoTile[]
}

/** A labelled contact sheet over tile files of any clip, composed in order. */
export interface DirectorVideoSheet {
  file: string
  title: string
  tiles: string[]
}

/** A grey plate (D-15): the empty set (characters hidden) from a camera at a frame; `file` is relative. */
export interface DirectorVideoStill {
  file: string
  frame: number
  cameraNodeId: string
  hideCharacters: true
  width: number
  height: number
}

export interface DirectorVideoJob {
  /** Missing = 'mannequin'. */
  figures?: FigureMode
  /** Missing = 'textured'. */
  props?: PropMode
  clips: DirectorVideoClip[]
  sheets: DirectorVideoSheet[]
  /** Plate stills (export plan videoJob.stills); missing = none. */
  stills?: DirectorVideoStill[]
}

export interface DirectorVideoClipResult {
  mp4: Uint8Array
  frames: number
  tiles: { file: string; png: Uint8Array }[]
}

export interface DirectorVideoLoadOptions {
  figures?: FigureMode
  /** 'clay' (10-02, D-08): every prop and primitive in one clay grey (clayProps.ts); default textured. */
  props?: PropMode
}

export interface DirectorVideoRenderer {
  load(doc: DirectorDocument, fcurves?: unknown, opts?: DirectorVideoLoadOptions): Promise<void>
  renderClip(clip: DirectorVideoClip): Promise<DirectorVideoClipResult>
  /** One PNG per still, characters hidden (props and primitives stay). */
  renderStills(stills: DirectorVideoStill[]): Promise<{ file: string; png: Uint8Array }[]>
  /** Evaluates `frame` and reports each character's proxy state (tests: nose yaw, hidden skinned meshes). */
  probeFigures(frame: number): ProxyFigureProbe[]
  dispose(): void
}

export interface Mp4JoinResult {
  mp4: Uint8Array
  frames: number
  seconds: number
  audio: 'copied' | 'dropped' | 'none'
  reason?: string
}

/** True when this browser can encode H.264 at the size (the whitebox never falls back to VP9/WebM). */
export async function canEncodeWhitebox(width: number, height: number, bitrate = 8_000_000): Promise<boolean> {
  return canEncodeVideo('avc', { width, height, quality: new Quality({ bitrate }) })
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) reject(new Error('Image capture failed: no image data was generated'))
      else blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject)
    }, 'image/png')
  })
}

// Pad frames past a moving cut (D-03): the camera keeps the pose it had at `holdAt`, everything else evaluates at
// the frame itself. renderExportFrame evaluates through the target, so the hold wraps the stage's evaluate.
function holdCameraTarget(stage: Stage, cam: THREE.PerspectiveCamera, holdAt: number): ExportTarget {
  return {
    scene: stage.scene,
    getCameraForExport: (id) => stage.getCameraForExport(id),
    evaluate(frame, userKeys, userKeysEnabled, chainCameraMotion) {
      stage.evaluate(holdAt, userKeys, userKeysEnabled, chainCameraMotion)
      const position = cam.position.clone()
      const quaternion = cam.quaternion.clone()
      const { fov, zoom } = cam
      stage.evaluate(frame, userKeys, userKeysEnabled, chainCameraMotion)
      cam.position.copy(position)
      cam.quaternion.copy(quaternion)
      cam.fov = fov
      cam.zoom = zoom
      cam.updateProjectionMatrix()
      cam.updateMatrixWorld()
    },
  }
}

// Plates: applySnapshot resets every root's visibility on each evaluate, so characters (proxies are children of the
// character root) are hidden after the stage's evaluate, inside the target, as holdCameraTarget holds the camera.
function hideCharactersTarget(stage: Stage): ExportTarget {
  return {
    scene: stage.scene,
    getCameraForExport: (id) => stage.getCameraForExport(id),
    evaluate(frame, userKeys, userKeysEnabled, chainCameraMotion) {
      stage.evaluate(frame, userKeys, userKeysEnabled, chainCameraMotion)
      for (const child of stage.scene.children) if (child.userData.isRiggedCharacter) child.visible = false
    },
  }
}

// Upstream export frames keep the editor floor grid (exportCameraLayerMask adds GRID_LAYER). Its screen-space lines
// (LineSegments2, 60 m segments trimmed at the near plane) do not hold depth against a set floor a few centimetres
// above y 0.002, so dark lines showed through the floor box in whitebox and plates. Taken off GRID_LAYER the grid is on
// EDITOR_LAYER only, which the export mask drops. Layers, not `visible`: applyEnvironment resets visible every frame.
function hideFloorGrid(scene: THREE.Scene): void {
  scene.children.find((child) => child.name === GRID_NAME)?.traverse((object) => object.layers.disable(GRID_LAYER))
}

export function createDirectorVideoRenderer(options: HeadlessRendererOptions): DirectorVideoRenderer {
  const stage = new Stage(options.resolveMediaUrl, { dracoDecoderPath: options.dracoDecoderPath })
  const offscreen = makeOffscreenRenderer(options.width ?? 1280, options.height ?? 720)

  return {
    async load(doc, fcurves, opts) {
      // Whitebox plates carry no editor name sprites; the caller's document stays unchanged.
      const renderDocument = structuredClone(doc)
      for (const node of renderDocument.content.nodes) {
        if (node.character) node.character.label = { ...node.character.label, showLabel: false }
        if (node.prop?.label) node.prop.label = { ...node.prop.label, showLabel: false }
        if (node.primitive?.label) node.primitive.label = { ...node.primitive.label, showLabel: false }
      }
      await stage.load(renderDocument)
      hideFloorGrid(stage.scene)
      if (opts?.figures === 'proxy') installProxyFigures(stage.scene, renderDocument)
      if (opts?.props === 'clay') installClayProps(stage)
      stage.setFcurves(fcurves != null ? FCurveSet.parse(fcurves) : null)
    },
    async renderClip(clip) {
      if (!stage.doc) throw new Error('Headless renderer has not loaded')
      const { width, height, fps } = clip
      if (!(await canEncodeWhitebox(width, height, clip.bitrate))) throw new Error('EXPORT_ENCODER_UNAVAILABLE')
      offscreen.renderer.setSize(width, height, false)
      const target = new BufferTarget()
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
      const source = new CanvasSource(offscreen.canvas, {
        codec: 'avc',
        quality: new Quality({ bitrate: clip.bitrate }),
        keyFrameInterval: clip.keyFrameIntervalSeconds,
      })
      output.addVideoTrack(source, { frameRate: fps })
      const tilesAt = new Map<number, DirectorVideoTile[]>()
      for (const tile of clip.tiles) tilesAt.set(tile.index, [...(tilesAt.get(tile.index) ?? []), tile])
      const tiles: DirectorVideoClipResult['tiles'] = []
      const gl = offscreen.renderer.getContext()
      await output.start()
      try {
        for (const [index, item] of clip.frames.entries()) {
          const cam = stage.getCameraForExport(item.cameraNodeId)
          if (!cam) throw new Error(`DIRECTOR_VIDEO_JOB_INVALID:camera not found: ${item.cameraNodeId}`)
          const exportStage = item.holdCameraAt == null ? stage : holdCameraTarget(stage, cam, item.holdCameraAt)
          renderExportFrame(
            {
              stage: exportStage,
              cameraId: item.cameraNodeId,
              label: 'director-export',
              width,
              height,
              userKeys: {},
              userKeysEnabled: false,
              chainCameraMotion: false,
            },
            item.frame,
            cam,
            offscreen.renderer,
          )
          gl.finish()
          for (const tile of tilesAt.get(index) ?? []) {
            tiles.push({ file: tile.file, png: await canvasToPng(offscreen.canvas) })
          }
          await source.add(index / fps, 1 / fps)
        }
        source.close()
        await output.finalize()
      } catch (error) {
        await output.cancel().catch(() => undefined)
        throw error
      }
      if (!target.buffer) throw new Error('MP4 output is empty')
      return { mp4: new Uint8Array(target.buffer), frames: clip.frames.length, tiles }
    },
    async renderStills(stills) {
      if (!stage.doc) throw new Error('Headless renderer has not loaded')
      const target = hideCharactersTarget(stage)
      const gl = offscreen.renderer.getContext()
      const out: { file: string; png: Uint8Array }[] = []
      for (const still of stills) {
        const cam = stage.getCameraForExport(still.cameraNodeId)
        if (!cam) throw new Error(`DIRECTOR_VIDEO_JOB_INVALID:camera not found: ${still.cameraNodeId}`)
        offscreen.renderer.setSize(still.width, still.height, false)
        renderExportFrame(
          {
            stage: target,
            cameraId: still.cameraNodeId,
            label: 'director-plate',
            width: still.width,
            height: still.height,
            userKeys: {},
            userKeysEnabled: false,
            chainCameraMotion: false,
          },
          still.frame,
          cam,
          offscreen.renderer,
        )
        gl.finish()
        out.push({ file: still.file, png: await canvasToPng(offscreen.canvas) })
      }
      return out
    },
    probeFigures(frame) {
      if (!stage.doc) throw new Error('Headless renderer has not loaded')
      stage.evaluate(frame, {}, false, false)
      return probeProxyFigures(stage.scene, stage.doc)
    },
    dispose() {
      offscreen.renderer.dispose()
      stage.dispose()
    },
  }
}

interface JoinInput {
  video: InputVideoTrack
  videoConfig: VideoDecoderConfig
  audio: InputAudioTrack | null
  audioConfig: AudioDecoderConfig | null
}

function sameBytes(a: AllowSharedBufferSource | undefined, b: AllowSharedBufferSource | undefined): boolean {
  if (!a || !b) return a === b
  const x = ArrayBuffer.isView(a) ? new Uint8Array(a.buffer, a.byteOffset, a.byteLength) : new Uint8Array(a)
  const y = ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b)
  return x.length === y.length && x.every((value, i) => value === y[i])
}

async function readJoinInput(bytes: Uint8Array, index: number): Promise<JoinInput> {
  const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS })
  const video = await input.getPrimaryVideoTrack()
  const videoConfig = video ? await video.getDecoderConfig() : null
  if (!video || !videoConfig) throw new Error(`EXPORT_JOIN_INVALID:input ${index} has no readable video track`)
  const audio = await input.getPrimaryAudioTrack()
  const audioConfig = audio ? await audio.getDecoderConfig() : null
  return { video, videoConfig, audio: audioConfig ? audio : null, audioConfig }
}

// Why audio cannot be copied unchanged, or null when every input has the same audio format.
function audioMismatch(inputs: JoinInput[]): string | null {
  const first = inputs[0]
  for (const [index, item] of inputs.entries()) {
    if (!item.audio || !item.audioConfig) return `input ${index} has no audio track`
    if (index === 0) continue
    const a = first.audioConfig!
    const b = item.audioConfig
    if (item.audio.codec !== first.audio!.codec || a.codec !== b.codec || a.sampleRate !== b.sampleRate
      || a.numberOfChannels !== b.numberOfChannels || !sameBytes(a.description, b.description)) {
      return `input ${index} audio format differs from input 0`
    }
  }
  return null
}

async function writeJoin(inputs: JoinInput[], withAudio: boolean, frameRate: number | undefined) {
  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const videoSource = new EncodedVideoPacketSource(inputs[0].video.codec!)
  output.addVideoTrack(videoSource, frameRate ? { frameRate } : {})
  const audioSource = withAudio ? new EncodedAudioPacketSource(inputs[0].audio!.codec!) : null
  if (audioSource) output.addAudioTrack(audioSource)
  await output.start()
  let offset = 0
  let frames = 0
  let audioEnd = -Infinity
  let audioFirst = true
  try {
    for (const item of inputs) {
      let end = 0
      for await (const packet of new EncodedPacketSink(item.video).packets()) {
        const meta = frames === 0 ? { decoderConfig: item.videoConfig } : undefined
        await videoSource.add(packet.clone({ timestamp: packet.timestamp + offset }), meta)
        frames += 1
        end = Math.max(end, packet.timestamp + packet.duration)
      }
      if (audioSource && item.audio) {
        // Audio is offset by the video end so sync holds; a packet overlapping the previous clip's audio tail
        // (AAC frames rarely end exactly on a video frame) is skipped.
        for await (const packet of new EncodedPacketSink(item.audio).packets()) {
          const timestamp = packet.timestamp + offset
          if (timestamp < audioEnd - 1e-6) continue
          await audioSource.add(packet.clone({ timestamp }), audioFirst ? { decoderConfig: item.audioConfig! } : undefined)
          audioFirst = false
          audioEnd = timestamp + packet.duration
        }
      }
      offset += end
    }
    await output.finalize()
  } catch (error) {
    await output.cancel().catch(() => undefined)
    throw error
  }
  if (!target.buffer) throw new Error('MP4 output is empty')
  return { mp4: new Uint8Array(target.buffer), frames, seconds: offset }
}

/**
 * Concatenates MP4 clips by packet copy. Every clip needs the same video codec, size and decoder config
 * (else EXPORT_JOIN_INVALID). Audio is copied when every clip has the same audio format; otherwise, or when the
 * audio copy fails, the result is video-only with `audio: 'dropped'` and the reason.
 */
export async function joinMp4Clips(clips: Uint8Array[]): Promise<Mp4JoinResult> {
  if (!clips.length) throw new Error('EXPORT_JOIN_INVALID:no inputs')
  const inputs: JoinInput[] = []
  for (const [index, bytes] of clips.entries()) inputs.push(await readJoinInput(bytes, index))
  const first = inputs[0]
  for (const [index, item] of inputs.entries()) {
    if (item.video.codec !== first.video.codec || item.videoConfig.codec !== first.videoConfig.codec) {
      throw new Error(`EXPORT_JOIN_INVALID:input ${index} video codec differs from input 0`)
    }
    if (item.video.codedWidth !== first.video.codedWidth || item.video.codedHeight !== first.video.codedHeight) {
      throw new Error(`EXPORT_JOIN_INVALID:input ${index} video size ${item.video.codedWidth}x${item.video.codedHeight}`
        + ` differs from ${first.video.codedWidth}x${first.video.codedHeight}`)
    }
    if (!sameBytes(item.videoConfig.description, first.videoConfig.description)) {
      throw new Error(`EXPORT_JOIN_INVALID:input ${index} video decoder config differs from input 0`)
    }
  }
  const rate = (await first.video.computePacketStats()).averagePacketRate
  const frameRate = Math.abs(rate - Math.round(rate)) < 0.01 && rate >= 1 ? Math.round(rate) : undefined
  const anyAudio = inputs.some((item) => item.audio)
  if (!anyAudio) return { ...(await writeJoin(inputs, false, frameRate)), audio: 'none' }
  const mismatch = audioMismatch(inputs)
  if (mismatch) return { ...(await writeJoin(inputs, false, frameRate)), audio: 'dropped', reason: mismatch }
  try {
    return { ...(await writeJoin(inputs, true, frameRate)), audio: 'copied' }
  } catch (error) {
    const reason = `audio packet copy failed: ${error instanceof Error ? error.message : String(error)}`
    return { ...(await writeJoin(inputs, false, frameRate)), audio: 'dropped', reason }
  }
}
