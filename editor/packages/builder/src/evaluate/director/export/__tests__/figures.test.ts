// Topview Director: proxy figure spec and pose warnings for the export whitebox (EXP-06, D-13).
import { describe, expect, test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../../contract/types'
import { figureWarnings, proxyFigureSpec } from '../figures'

function character(id: string, posePresetId?: string): DraftNode {
  return {
    id,
    type: 'character',
    character: { animation: { mode: 'pose', controlValues: {}, ...(posePresetId ? { posePresetId } : {}) } },
  } as unknown as DraftNode
}

function doc(nodes: DraftNode[]): DirectorDocument {
  return { content: { nodes } } as unknown as DirectorDocument
}

describe('proxyFigureSpec', () => {
  test('man (1.805 m): body, head and nose sizes from the height, rounded to 1e-4', () => {
    const s = proxyFigureSpec(1.805)
    expect(s.height).toBe(1.805)
    expect(s.body).toEqual({ radius: 0.2166, length: 1.1191, y: 0.7762, depthScale: 0.7 })
    expect(s.head).toEqual({ radius: 0.1173, y: 1.6877 })
    expect(s.head.y).toBeCloseTo(1.805 - 0.1173, 4)
    expect(s.nose).toEqual({ radius: 0.0293, length: 0.0704, y: 1.6701, z: 0.1115 })
  })

  test('female (1.6 m) and child (1.0 m)', () => {
    expect(proxyFigureSpec(1.6).body.radius).toBe(0.192)
    expect(proxyFigureSpec(1.6).head).toEqual({ radius: 0.104, y: 1.496 })
    expect(proxyFigureSpec(1.0).body).toEqual({ radius: 0.12, length: 0.62, y: 0.43, depthScale: 0.7 })
  })

  test('the body capsule stays below the head and the nose sits in front of the head centre', () => {
    for (const h of [1.0, 1.359, 1.6, 1.805]) {
      const s = proxyFigureSpec(h)
      const bodyTop = s.body.y + s.body.length / 2 + s.body.radius
      expect(bodyTop).toBeCloseTo(0.86 * h, 3)
      expect(bodyTop).toBeLessThan(s.head.y)
      expect(s.head.y + s.head.radius).toBeCloseTo(h, 3)
      expect(s.nose.z).toBeGreaterThan(s.head.radius * 0.9)
      expect(s.nose.y).toBeLessThan(s.head.y)
    }
  })
})

describe('figureWarnings', () => {
  test('a seated library pose warns PROXY_FIGURE_POSE (drawn standing)', () => {
    expect(figureWarnings(doc([character('a', 'a3d_pose_sit-chair-relaxed')]))).toEqual([
      { code: 'PROXY_FIGURE_POSE', nodeId: 'a', poseId: 'a3d_pose_sit-chair-relaxed' },
    ])
    expect(figureWarnings(doc([character('b', 'a3d_pose_lay-back'), character('c', 'a3d_pose_action-punch')])).map((w) => w.nodeId))
      .toEqual(['b', 'c'])
  })

  test('standing, walking and t-pose library poses, legacy standing presets and no pose do not warn', () => {
    const nodes = [
      character('a', 'a3d_pose_stand-arms-behind-back'),
      character('b', 'a3d_pose_loco-walk-fwd'),
      character('c', 'a3d_pose_t-pose'),
      character('d', 'stand'),
      character('e'),
    ]
    expect(figureWarnings(doc(nodes))).toEqual([])
  })

  test('library pose ids stored without the a3d_pose_ prefix (pose batch) read the same category', () => {
    const nodes = [
      character('a', 'stand-arms-behind-back'),
      character('b', 'loco-walk-fwd'),
      character('c', 'a3d_pose_stand-arms-down'),
      character('d', 'sit-chair-relaxed'),
      character('e', 'a3d_pose_sit-chair-relaxed'),
    ]
    expect(figureWarnings(doc(nodes))).toEqual([
      { code: 'PROXY_FIGURE_POSE', nodeId: 'd', poseId: 'sit-chair-relaxed' },
      { code: 'PROXY_FIGURE_POSE', nodeId: 'e', poseId: 'a3d_pose_sit-chair-relaxed' },
    ])
  })

  test('legacy seated presets warn; props and cameras are ignored', () => {
    const prop = { id: 'p', type: 'prop' } as unknown as DraftNode
    expect(figureWarnings(doc([character('a', 'sit'), prop])).map((w) => w.poseId)).toEqual(['sit'])
    expect(figureWarnings(doc([]))).toEqual([])
  })
})
