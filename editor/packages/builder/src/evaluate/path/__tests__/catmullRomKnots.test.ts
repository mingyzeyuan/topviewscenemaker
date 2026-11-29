import assert from 'node:assert/strict'
import { test } from 'vitest'
import { catmullRomKnotU, catmullRomPointAt, type SampledPoint } from '../catmullRom'

const pts = (coords: [number, number, number][]) => coords.map(([x, y, z]) => ({ position: { x, y, z } }))

const OPEN_SETS: [number, number, number][][] = [
  [[0, 0, 0], [3, 0.5, 1]],
  [[0, 0, 0], [2, 0.3, 1], [4, -0.2, -1]],
  [[0, 0, 0], [1, 0.4, 2], [3, 0.1, 2.5], [5, -0.3, 0]],
  [[0, 0, 0], [1, 0.2, 1.5], [2.5, 0.5, 2], [4, 0.1, 1], [4.5, -0.2, -0.5], [3, 0.3, -2], [1, 0, -2.5]],
]

function assertKnotsHitPoints(points: ReturnType<typeof pts>, closed: boolean, u: number[]): void {
  const out: SampledPoint = { x: 0, y: 0, z: 0 }
  for (let k = 0; k < points.length; k++) {
    catmullRomPointAt(points, closed, u[k], out)
    const p = points[k].position
    const d = Math.hypot(out.x - p.x, out.y - p.y, out.z - p.z)
    assert.ok(d < 1e-6, `point ${k}: distance ${d}`)
  }
}

function assertIncreasing(u: number[]): void {
  for (let k = 1; k < u.length; k++) assert.ok(u[k] > u[k - 1], `u[${k}]=${u[k]} <= u[${k - 1}]=${u[k - 1]}`)
}

test('open curves: knot u starts at 0, ends at 1, increases and lands on every control point', () => {
  for (const coords of OPEN_SETS) {
    const points = pts(coords)
    const u = catmullRomKnotU(points, false)
    assert.equal(u.length, points.length)
    assert.equal(u[0], 0)
    assert.ok(Math.abs(u[u.length - 1] - 1) < 1e-12)
    assertIncreasing(u)
    assertKnotsHitPoints(points, false, u)
  }
})

test('closed curve: knot u starts at 0, increases and lands on every control point', () => {
  const points = pts([[0, 0, 0], [3, 0.2, 0.5], [3.5, -0.1, 3], [0.5, 0.4, 2.5]])
  const u = catmullRomKnotU(points, true)
  assert.equal(u.length, 4)
  assert.equal(u[0], 0)
  assertIncreasing(u)
  assert.ok(u[3] < 1)
  assertKnotsHitPoints(points, true, u)
})

test('coincident points (zero length) give evenly spaced u without NaN', () => {
  const points = pts([[1, 0, 1], [1, 0, 1], [1, 0, 1], [1, 0, 1]])
  assert.deepEqual(catmullRomKnotU(points, false), [0, 1 / 3, 2 / 3, 1])
})

test('single point gives [0], empty gives []', () => {
  assert.deepEqual(catmullRomKnotU(pts([[2, 0, 2]]), false), [0])
  assert.deepEqual(catmullRomKnotU([], false), [])
})
