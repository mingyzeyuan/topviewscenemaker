import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { DraftNode, PathWaypoint, WaypointPathClip } from '../../../contract/types'
import {
  buildWaypointPlan,
  sampleWaypointPlan,
  waypointPlanFor,
  yawOf,
  WAYPOINT_EASE_SECONDS,
  type WaypointPlan,
  type WaypointSample,
} from '../waypointPath'

const FPS = 24

function character(x = 0, y = 0, z = 0): DraftNode {
  return {
    id: 'char_a',
    type: 'character',
    name: 'A',
    visible: true,
    locked: false,
    transform: {
      position: { x, y, z },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
  }
}

function clipOf(frameStart: number, waypoints: Omit<PathWaypoint, 'id'>[]): WaypointPathClip {
  const wps = waypoints.map((w, i) => ({ id: `w${i + 1}`, ...w }))
  return {
    id: 'wpath_a',
    target: { type: 'character', nodeId: 'char_a' },
    frameStart,
    frameEnd: wps.length ? wps[wps.length - 1].frame : frameStart,
    waypoints: wps,
  }
}

function newSample(): WaypointSample {
  return { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: 0 }
}

function planOf(clip: WaypointPathClip, node = character()): WaypointPlan {
  const plan = buildWaypointPlan(node, clip, FPS)
  assert.ok(plan, 'plan should build')
  return plan
}

function at(plan: WaypointPlan, frame: number): WaypointSample {
  const s = newSample()
  sampleWaypointPlan(plan, frame, s)
  return s
}

function speed(plan: WaypointPlan, f: number): number {
  const a = at(plan, f - 0.5)
  const b = at(plan, f + 0.5)
  return Math.hypot(b.x - a.x, b.z - a.z)
}

function near(a: number, b: number, eps: number, label: string): void {
  assert.ok(Math.abs(a - b) < eps, `${label}: ${a} vs ${b}`)
}

function assertAt(s: WaypointSample, x: number, z: number, eps: number, label: string): void {
  near(s.x, x, eps, `${label} x`)
  near(s.z, z, eps, `${label} z`)
}

test('ease frames = round(0.5 s * fps)', () => {
  assert.equal(WAYPOINT_EASE_SECONDS, 0.5)
  const plan = planOf(clipOf(0, [{ x: 4, z: 0, frame: 48 }]))
  assert.equal(plan.easeFrames, 12)
  assert.equal(plan.turnFrames, 12)
})

test('straight pass-through: exact waypoint, no stop, steady cruise, eased start and end', () => {
  const plan = planOf(clipOf(0, [{ x: 4, z: 0, frame: 48 }, { x: 8, z: 0, frame: 96 }]))
  const cruise = 4 / 42
  assertAt(at(plan, 48), 4, 0, 1e-6, 'f48')
  assert.ok(speed(plan, 48) > 0.9 * cruise, `speed at w1 ${speed(plan, 48)}`)
  for (const f of [20, 30, 60, 75]) {
    const v = speed(plan, f)
    assert.ok(Math.abs(v - cruise) / cruise < 0.01, `cruise at ${f}: ${v} vs ${cruise}`)
  }
  assert.ok(speed(plan, 0.5) < 0.05 * cruise, `ease-in ${speed(plan, 0.5)}`)
  assert.ok(speed(plan, 95.5) < 0.05 * cruise, `ease-out ${speed(plan, 95.5)}`)
  assertAt(at(plan, 96), 8, 0, 1e-6, 'f96')
  assert.equal(at(plan, 48).phase, 'moving')
})

test('curved path: passes through every waypoint at its arrival frame; height follows the character', () => {
  const wps = [
    { x: 2, z: 3, frame: 40 },
    { x: 5, z: 1, frame: 90 },
    { x: 6, z: 6, frame: 150 },
  ]
  for (const y of [0, 0.25]) {
    const plan = planOf(clipOf(0, wps), character(0, y, 0))
    for (const w of wps) assertAt(at(plan, w.frame), w.x, w.z, 1e-6, `y=${y} f${w.frame}`)
    assert.equal(plan.y, y)
    for (const p of plan.points) assert.equal(p.position.y, y)
    for (let f = 0; f <= 200; f++) {
      const s = at(plan, f)
      assert.ok(Number.isFinite(s.x) && Number.isFinite(s.z), `finite at ${f}`)
    }
  }
})

test('wait: holds exactly at the waypoint, eases in and out, stays continuous', () => {
  const plan = planOf(clipOf(0, [{ x: 4, z: 0, frame: 48, wait: 24 }, { x: 8, z: 0, frame: 120 }]))
  for (const f of [48, 50, 60, 60.5, 71, 72]) {
    const s = at(plan, f)
    assert.equal(s.x, 4, `x at ${f}`)
    assert.equal(s.z, 0, `z at ${f}`)
    assert.equal(s.phase, 'stopped', `phase at ${f}`)
    assert.equal(s.knot, 1)
  }
  const cruise1 = plan.legs[0].v
  const cruise2 = plan.legs[1].v
  assert.ok(speed(plan, 47.5) < 0.5 * cruise1, `arrive ${speed(plan, 47.5)}`)
  assert.ok(speed(plan, 72.5) < 0.5 * cruise2, `depart ${speed(plan, 72.5)}`)
  for (const f of [48, 72]) {
    const a = at(plan, f - 1e-3)
    const b = at(plan, f)
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-3, `jump before ${f}`)
    const c = at(plan, f + 1e-3)
    assert.ok(Math.hypot(c.x - b.x, c.z - b.z) < 1e-3, `jump after ${f}`)
  }
})

test('fractional frames stay finite; far future returns the last waypoint as after', () => {
  const plan = planOf(clipOf(0, [{ x: 4, z: 0, frame: 48, wait: 24 }, { x: 8, z: 3, frame: 120 }]))
  for (let f = -10; f <= 130; f += 0.37) {
    const s = at(plan, f)
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.z) && Number.isFinite(s.travelYaw), `NaN at ${f}`)
  }
  const s = at(plan, 1e6)
  assert.equal(s.phase, 'after')
  assert.equal(s.x, 8)
  assert.equal(s.z, 3)
  assert.equal(s.knot, 2)
  const b = at(plan, -5)
  assert.equal(b.phase, 'before')
  assert.equal(b.x, 0)
  assert.equal(b.z, 0)
  assert.equal(b.knot, 0)
})

test('short leg: ramps clamp to half the leg and still arrive on time', () => {
  const plan = planOf(clipOf(0, [{ x: 1, z: 0, frame: 6 }]))
  assert.equal(plan.legs[0].rIn, 3)
  assert.equal(plan.legs[0].rOut, 3)
  for (let f = 0; f <= 6; f += 0.25) {
    const s = at(plan, f)
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.z), `NaN at ${f}`)
  }
  assertAt(at(plan, 6), 1, 0, 1e-6, 'f6')
  assertAt(at(plan, 3), 0.5, 0, 1e-3, 'f3 midpoint')
  let prev = -1
  for (let f = 0; f <= 6; f += 0.25) {
    const x = at(plan, f).x
    assert.ok(x >= prev - 1e-9, `monotonic at ${f}`)
    prev = x
  }
})

test('zero-length leg: no NaN, stays at the start through the leg', () => {
  const only = planOf(clipOf(0, [{ x: 0, z: 0, frame: 24 }]))
  for (let f = -2; f <= 30; f += 0.5) {
    const s = at(only, f)
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.z) && Number.isFinite(s.travelYaw), `NaN at ${f}`)
    assertAt(s, 0, 0, 1e-9, `f${f}`)
  }
  const mixed = planOf(clipOf(0, [{ x: 0, z: 0, frame: 24 }, { x: 4, z: 0, frame: 72 }]))
  for (let f = 0; f <= 24; f += 0.5) {
    const s = at(mixed, f)
    assert.ok(Number.isFinite(s.travelYaw), `yaw NaN at ${f}`)
    assertAt(s, 0, 0, 1e-9, `mixed f${f}`)
  }
  assertAt(at(mixed, 72), 4, 0, 1e-6, 'mixed f72')
  near(at(mixed, 48).travelYaw, 90, 1e-3, 'mixed yaw')
})

test('invalid clips return null without throwing', () => {
  const node = character()
  assert.equal(buildWaypointPlan(node, clipOf(0, []), FPS), null)
  assert.equal(buildWaypointPlan(node, clipOf(48, [{ x: 1, z: 0, frame: 48 }]), FPS), null)
  assert.equal(buildWaypointPlan(node, clipOf(50, [{ x: 1, z: 0, frame: 48 }]), FPS), null)
  assert.equal(
    buildWaypointPlan(node, clipOf(0, [{ x: 1, z: 0, frame: 48, wait: 24 }, { x: 2, z: 0, frame: 72 }]), FPS),
    null,
  )
  assert.equal(
    buildWaypointPlan(node, clipOf(0, [{ x: 1, z: 0, frame: 48 }, { x: 2, z: 0, frame: 40 }]), FPS),
    null,
  )
  assert.equal(buildWaypointPlan(node, clipOf(0, [{ x: Number.NaN, z: 0, frame: 48 }]), FPS), null)
  assert.equal(buildWaypointPlan(node, clipOf(0, [{ x: 1, z: Infinity, frame: 48 }]), FPS), null)
  assert.equal(buildWaypointPlan(node, clipOf(0, [{ x: 1, z: 0, frame: 48 }]), Number.NaN), null)
  assert.equal(buildWaypointPlan(character(Number.NaN), clipOf(0, [{ x: 1, z: 0, frame: 48 }]), FPS), null)
  assert.equal(buildWaypointPlan(node, clipOf(Number.NaN, [{ x: 1, z: 0, frame: 48 }]), FPS), null)
})

test('travel yaw: +X = 90, +Z = 0; stopped / after use the tangent at the knot', () => {
  assert.equal(yawOf(1, 0), 90)
  assert.equal(yawOf(0, 1), 0)
  const px = planOf(clipOf(0, [{ x: 4, z: 0, frame: 48 }, { x: 8, z: 0, frame: 96 }]))
  near(at(px, 30).travelYaw, 90, 1e-3, '+X mid-leg')
  near(at(px, 70).travelYaw, 90, 1e-3, '+X second leg')
  near(at(px, 200).travelYaw, 90, 1e-3, '+X after')
  const pz = planOf(clipOf(0, [{ x: 0, z: 5, frame: 48 }]))
  near(at(pz, 24).travelYaw, 0, 1e-3, '+Z mid-leg')
  near(at(pz, 100).travelYaw, 0, 1e-3, '+Z after')

  const curved = planOf(clipOf(0, [{ x: 4, z: 0, frame: 48, wait: 24 }, { x: 4, z: 6, frame: 120 }]))
  const stopped = at(curved, 60)
  assert.equal(stopped.phase, 'stopped')
  const justBefore = at(curved, 48 - 1e-3)
  const diff = Math.abs(((stopped.travelYaw - justBefore.travelYaw + 540) % 360) - 180)
  assert.ok(diff < 1, `stopped yaw ${stopped.travelYaw} vs arrival ${justBefore.travelYaw}`)
  const after = at(curved, 500)
  const lastArrive = at(curved, 120 - 1e-3)
  const diff2 = Math.abs(((after.travelYaw - lastArrive.travelYaw + 540) % 360) - 180)
  assert.ok(diff2 < 1, `after yaw ${after.travelYaw} vs arrival ${lastArrive.travelYaw}`)
})

test('waypointPlanFor memoises by content: same plan and points array for equal content', () => {
  const node = character(1, 0, 2)
  const a = waypointPlanFor(node, clipOf(0, [{ x: 4, z: 0, frame: 48 }]), FPS)
  const b = waypointPlanFor(node, clipOf(0, [{ x: 4, z: 0, frame: 48 }]), FPS)
  assert.ok(a)
  assert.equal(a, b)
  assert.equal(a.points, b!.points)
  const c = waypointPlanFor(node, clipOf(0, [{ x: 5, z: 0, frame: 48 }]), FPS)
  assert.notEqual(c, a)
  assert.notEqual(c!.points, a.points)
  const moved = waypointPlanFor(character(2, 0, 2), clipOf(0, [{ x: 4, z: 0, frame: 48 }]), FPS)
  assert.notEqual(moved, a)
  assert.equal(waypointPlanFor(node, clipOf(0, []), FPS), null)
})
