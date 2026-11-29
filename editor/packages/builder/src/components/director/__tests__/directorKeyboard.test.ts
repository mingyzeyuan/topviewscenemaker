// Topview Director: Director shortcut routing (05-06). Handled keys return true so the capture listener swallows them.
import { describe, expect, it, vi } from 'vitest'
import { handleDirectorKey, isBodyKey, type DirectorKeyTarget } from '../hooks/useDirectorKeyboard'

function key(init: Partial<KeyboardEvent>) {
  return { key: '', code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...init }
}

function target(selection: DirectorKeyTarget['selection'] = null) {
  return { selection, togglePlay: vi.fn(), select: vi.fn() }
}

describe('handleDirectorKey', () => {
  it('Alt+V toggles Director playback', () => {
    const w = target()
    expect(handleDirectorKey(w, key({ key: 'v', code: 'KeyV', altKey: true }))).toBe(true)
    expect(w.togglePlay).toHaveBeenCalledTimes(1)
  })

  it('Alt+V with another modifier is not handled', () => {
    const w = target()
    expect(handleDirectorKey(w, key({ key: 'V', code: 'KeyV', altKey: true, shiftKey: true }))).toBe(false)
    expect(handleDirectorKey(w, key({ key: 'v', code: 'KeyV', altKey: true, ctrlKey: true }))).toBe(false)
    expect(w.togglePlay).not.toHaveBeenCalled()
  })

  it('C toggles the Cut / Free view (05-11); Shift+C and Ctrl+C are not taken', () => {
    const w = { ...target(), view: 'cut' as const, setView: vi.fn() }
    expect(handleDirectorKey(w, key({ key: 'c', code: 'KeyC' }))).toBe(true)
    expect(w.setView).toHaveBeenCalledWith('free')
    const free = { ...target(), view: 'free' as const, setView: vi.fn() }
    expect(handleDirectorKey(free, key({ key: 'c', code: 'KeyC' }))).toBe(true)
    expect(free.setView).toHaveBeenCalledWith('cut')
    expect(handleDirectorKey(w, key({ key: 'C', code: 'KeyC', shiftKey: true }))).toBe(false)
    expect(handleDirectorKey(w, key({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBe(false)
    expect(w.setView).toHaveBeenCalledTimes(1)
  })

  it('Escape clears a Director selection', () => {
    const w = target({ kind: 'cut', id: 'c1' })
    expect(handleDirectorKey(w, key({ key: 'Escape', code: 'Escape' }))).toBe(true)
    expect(w.select).toHaveBeenCalledWith(null)
  })

  it('Escape without a Director selection is left to upstream layers', () => {
    const w = target()
    expect(handleDirectorKey(w, key({ key: 'Escape', code: 'Escape' }))).toBe(false)
    expect(w.select).not.toHaveBeenCalled()
  })

  it('other keys (Space, WASD, plain V) are not handled yet', () => {
    const w = target({ kind: 'cut', id: 'c1' })
    for (const k of [key({ key: ' ', code: 'Space' }), key({ key: 'w', code: 'KeyW' }), key({ key: 'v', code: 'KeyV' })]) {
      expect(handleDirectorKey(w, k)).toBe(false)
    }
  })
})

describe('handleDirectorKey: cut editor keys (05-10)', () => {
  const cuts = [
    { id: 'c1', cameraNodeId: 'camA', sourceFrameStart: 0, sourceFrameEnd: 47 },
    { id: 'c2', cameraNodeId: 'camB', sourceFrameStart: 48, sourceFrameEnd: 95 },
  ]
  const doc = {
    content: {
      nodes: [],
      timeline: { frameStart: 0, frameEnd: 119, fps: 24 },
      editorial: { version: 1, activeSequenceId: 's', sequences: [{ id: 's', clips: cuts }] },
    },
  }

  function editor(selection: DirectorKeyTarget['selection'] = null, playhead = 60) {
    return {
      selection,
      playhead,
      document: doc as never,
      togglePlay: vi.fn(),
      select: vi.fn(),
      seek: vi.fn(),
      apply: vi.fn(() => null),
    }
  }

  it('B splits the cut under the playhead (one apply, labelled)', () => {
    const w = editor()
    expect(handleDirectorKey(w, key({ key: 'b', code: 'KeyB' }), (k) => `T:${k}`)).toBe(true)
    expect(w.apply).toHaveBeenCalledWith('T:director.gesture.split', [{ op: 'cut', camera: 'camB', start: '60f' }])
  })

  it('B at a cut start is handled but writes nothing', () => {
    const w = editor(null, 48)
    expect(handleDirectorKey(w, key({ key: 'b', code: 'KeyB' }))).toBe(true)
    expect(w.apply).not.toHaveBeenCalled()
  })

  it('Delete removes the selected cut and clears the selection; without a cut selection it falls through', () => {
    const w = editor({ kind: 'cut', id: 'c2' })
    expect(handleDirectorKey(w, key({ key: 'Delete', code: 'Delete' }))).toBe(true)
    expect(w.apply).toHaveBeenCalledWith('director.gesture.delete', [{ op: 'cut-remove', id: 'c2' }])
    expect(w.select).toHaveBeenCalledWith(null)
    expect(handleDirectorKey(editor(), key({ key: 'Backspace', code: 'Backspace' }))).toBe(false)
  })

  it('arrows step one frame, Shift+arrows jump to cut boundaries, Home / End to the cut list ends', () => {
    const cases: [Partial<KeyboardEvent>, number][] = [
      [{ key: 'ArrowLeft', code: 'ArrowLeft' }, 59],
      [{ key: 'ArrowRight', code: 'ArrowRight' }, 61],
      [{ key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true }, 48],
      [{ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }, 95],
      [{ key: 'Home', code: 'Home' }, 0],
      [{ key: 'End', code: 'End' }, 95],
    ]
    for (const [k, frame] of cases) {
      const w = editor()
      expect(handleDirectorKey(w, key(k)), JSON.stringify(k)).toBe(true)
      expect(w.seek).toHaveBeenCalledWith(frame)
    }
  })

  it('calls the workspace methods bound (a class instance keeps `this`)', () => {
    class Workspace {
      selection = null
      playhead = 60
      document = doc as never
      seen: number[] = []
      togglePlay() {}
      select() {}
      seek(frame: number) {
        this.seen.push(frame)
      }
      apply() {
        return null
      }
    }
    const w = new Workspace()
    expect(handleDirectorKey(w as unknown as DirectorKeyTarget, key({ key: 'ArrowRight', code: 'ArrowRight' }))).toBe(true)
    expect(w.seen).toEqual([61])
  })

  it('Ctrl / Cmd combinations are left to upstream (undo, redo)', () => {
    const w = editor({ kind: 'cut', id: 'c1' })
    expect(handleDirectorKey(w, key({ key: 'z', code: 'KeyZ', ctrlKey: true }))).toBe(false)
    expect(handleDirectorKey(w, key({ key: 'b', code: 'KeyB', metaKey: true }))).toBe(false)
  })
})

describe('handleDirectorKey: path keys (05-14)', () => {
  const clip = {
    id: 'p1',
    target: { type: 'character', nodeId: 'liu' },
    frameStart: 0,
    frameEnd: 48,
    waypoints: [{ id: 'a', x: 1, z: 0, frame: 24 }, { id: 'b', x: 2, z: 0, frame: 48 }],
  }
  const doc = {
    content: {
      nodes: [],
      timeline: { frameStart: 0, frameEnd: 119, fps: 24, animation: { waypointPathClips: [clip] } },
    },
  }

  function editor(selection: DirectorKeyTarget['selection'] = null, pathMode: { kind: 'add'; character: string } | null = null) {
    return {
      selection,
      pathMode,
      playhead: 0,
      document: doc as never,
      togglePlay: vi.fn(),
      select: vi.fn(),
      seek: vi.fn(),
      finishAddPath: vi.fn(),
      apply: vi.fn(() => null),
    }
  }

  it('Delete removes the selected waypoint (one path edit, ids kept) and clears the selection', () => {
    const w = editor({ kind: 'waypoint', clipId: 'p1', waypointId: 'a' })
    expect(handleDirectorKey(w, key({ key: 'Delete', code: 'Delete' }), (k) => `T:${k}`)).toBe(true)
    expect(w.apply).toHaveBeenCalledWith('T:director.path.undo.delete', [{
      op: 'path',
      id: 'p1',
      character: { node: 'liu' },
      start: '0f',
      waypoints: [{ id: 'b', x: 2, z: 0, at: '48f' }],
    }])
    expect(w.select).toHaveBeenCalledWith(null)
  })

  it('Backspace on the last waypoint clears the path; a stale waypoint selection falls through', () => {
    const single = { ...clip, waypoints: [clip.waypoints[0]] }
    const w = { ...editor({ kind: 'waypoint', clipId: 'p1', waypointId: 'a' }), document: { content: { ...doc.content, timeline: { ...doc.content.timeline, animation: { waypointPathClips: [single] } } } } as never }
    expect(handleDirectorKey(w, key({ key: 'Backspace', code: 'Backspace' }))).toBe(true)
    expect(w.apply).toHaveBeenCalledWith('director.path.undo.delete', [{ op: 'path-clear', character: { node: 'liu' } }])
    const stale = editor({ kind: 'waypoint', clipId: 'p1', waypointId: 'gone' })
    expect(handleDirectorKey(stale, key({ key: 'Delete', code: 'Delete' }))).toBe(false)
    expect(stale.apply).not.toHaveBeenCalled()
  })

  it('Delete removes the selected line (05-16); a stale line selection falls through', () => {
    const line = { id: 'l1', target: { type: 'character', nodeId: 'liu' }, kind: 'action', text: 'sits', frameStart: 0, frameEnd: 10 }
    const lineDoc = { content: { ...doc.content, timeline: { ...doc.content.timeline, animation: { scriptClips: [line] } } } }
    const w = { ...editor({ kind: 'line', id: 'l1' }), document: lineDoc as never }
    expect(handleDirectorKey(w, key({ key: 'Delete', code: 'Delete' }), (k) => `T:${k}`)).toBe(true)
    expect(w.apply).toHaveBeenCalledWith('T:director.line.undo.delete', [{ op: 'line-remove', id: 'l1' }])
    expect(w.select).toHaveBeenCalledWith(null)
    const stale = { ...editor({ kind: 'line', id: 'gone' }), document: lineDoc as never }
    expect(handleDirectorKey(stale, key({ key: 'Backspace', code: 'Backspace' }))).toBe(false)
    expect(stale.apply).not.toHaveBeenCalled()
  })

  it('Escape / Enter leave add-path mode first; Escape then clears the selection', () => {
    const w = editor({ kind: 'waypoint', clipId: 'p1', waypointId: 'a' }, { kind: 'add', character: 'liu' })
    expect(handleDirectorKey(w, key({ key: 'Escape', code: 'Escape' }))).toBe(true)
    expect(w.finishAddPath).toHaveBeenCalledTimes(1)
    expect(w.select).not.toHaveBeenCalled()
    expect(handleDirectorKey(w, key({ key: 'Enter', code: 'Enter' }))).toBe(true)
    expect(w.finishAddPath).toHaveBeenCalledTimes(2)
    const idle = editor({ kind: 'waypoint', clipId: 'p1', waypointId: 'a' })
    expect(handleDirectorKey(idle, key({ key: 'Escape', code: 'Escape' }))).toBe(true)
    expect(idle.select).toHaveBeenCalledWith(null)
    expect(handleDirectorKey(idle, key({ key: 'Enter', code: 'Enter' }))).toBe(false)
  })
})

describe('isBodyKey (05-21, D-19)', () => {
  const body = { tag: 'body' }
  const doc = { body } as unknown as Document

  it('routes a key whose target is <body> (focus fell out of the editor after a click)', () => {
    expect(isBodyKey(body as unknown as EventTarget, doc)).toBe(true)
  })

  it('leaves keys aimed at an element (the root listeners or the host see them) and documents without a body', () => {
    expect(isBodyKey({ tag: 'button' } as unknown as EventTarget, doc)).toBe(false)
    expect(isBodyKey(null, doc)).toBe(false)
    expect(isBodyKey(null, { body: null } as unknown as Document)).toBe(false)
  })
})
