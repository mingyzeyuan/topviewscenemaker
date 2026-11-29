// Topview Director: character identity colours (D-09). One fixed palette of distinct, saturated colours (no skin
// tones, far from the set greys), CIEDE2000 distance, the nearest palette name for a custom hex, colour input
// parsing for the `character` op and scene-script `cast`, and the deterministic resolved colour per character that
// Studio (paths, lanes, cast), the export (proxy figures, scene.json marker, h3 mapping) and lint all read.
// Pure: no three, no DOM.
import type { DirectorDocument } from '../../contract/types'

export type PaletteId = 'blue' | 'red' | 'green' | 'yellow' | 'pink' | 'cyan' | 'purple' | 'lime' | 'navy' | 'teal'

/** Order matters: defaults are handed out in this order, so the first characters get the most distinct colours. */
export const IDENTITY_PALETTE: readonly { id: PaletteId; hex: string }[] = [
  { id: 'blue', hex: '#1F5FE0' },
  { id: 'red', hex: '#D92B2B' },
  { id: 'green', hex: '#1E9E46' },
  { id: 'yellow', hex: '#F2C200' },
  { id: 'pink', hex: '#E0379B' },
  { id: 'cyan', hex: '#00A8C8' },
  { id: 'purple', hex: '#8A3FD9' },
  { id: 'lime', hex: '#86C41A' },
  { id: 'navy', hex: '#1E2F8C' },
  { id: 'teal', hex: '#0E8C7F' },
]

/** Lint warns CHARACTER_COLORS_CLOSE below this ΔE2000 (the palette's closest pair is about 17). */
export const COLOR_CLOSE_DELTA_E = 15

/** Stored on the character node as `node.director.color`; scriptId / written only when a scene script wrote it. */
export interface IdentityColor {
  hex: string
  name: PaletteId
  scriptId?: string
  written?: string
}

export interface ResolvedColor {
  nodeId: string
  hex: string
  name: PaletteId
  source: 'set' | 'default'
}

export interface Lab {
  L: number
  a: number
  b: number
}

const HEX_RE = /^#[0-9A-Fa-f]{6}$/
const PALETTE_IDS = new Set<string>(IDENTITY_PALETTE.map((p) => p.id))

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function isPaletteId(v: unknown): v is PaletteId {
  return typeof v === 'string' && PALETTE_IDS.has(v)
}

// ---------------------------------------------------------------- CIEDE2000

/** sRGB hex -> CIELAB (D65 white, 2° observer). */
function hexToLab(hex: string): Lab {
  const channel = (k: number): number => {
    const c = parseInt(hex.slice(1 + 2 * k, 3 + 2 * k), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const r = channel(0)
  const g = channel(1)
  const b = channel(2)
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116)
  const fy = f(y)
  return { L: 116 * fy - 16, a: 500 * (f(x) - fy), b: 200 * (fy - f(z)) }
}

const rad = (deg: number): number => (deg * Math.PI) / 180
const deg = (r: number): number => (r * 180) / Math.PI

/** CIEDE2000 colour difference of two Lab colours (Sharma, Wu, Dalal 2005; kL = kC = kH = 1). */
export function deltaE2000Lab(c1: Lab, c2: Lab): number {
  const C1 = Math.hypot(c1.a, c1.b)
  const C2 = Math.hypot(c2.a, c2.b)
  const Cbar7 = ((C1 + C2) / 2) ** 7
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + 25 ** 7)))
  const a1 = (1 + G) * c1.a
  const a2 = (1 + G) * c2.a
  const Cp1 = Math.hypot(a1, c1.b)
  const Cp2 = Math.hypot(a2, c2.b)
  const hue = (b: number, a: number): number => (b === 0 && a === 0 ? 0 : (deg(Math.atan2(b, a)) + 360) % 360)
  const h1 = hue(c1.b, a1)
  const h2 = hue(c2.b, a2)

  const dL = c2.L - c1.L
  const dC = Cp2 - Cp1
  let dh = 0
  if (Cp1 * Cp2 !== 0) {
    dh = h2 - h1
    if (dh > 180) dh -= 360
    else if (dh < -180) dh += 360
  }
  const dH = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin(rad(dh / 2))

  const Lbar = (c1.L + c2.L) / 2
  const Cbar = (Cp1 + Cp2) / 2
  let hbar = h1 + h2
  if (Cp1 * Cp2 !== 0) {
    if (Math.abs(h1 - h2) <= 180) hbar = (h1 + h2) / 2
    else hbar = h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2
  }
  const T =
    1 -
    0.17 * Math.cos(rad(hbar - 30)) +
    0.24 * Math.cos(rad(2 * hbar)) +
    0.32 * Math.cos(rad(3 * hbar + 6)) -
    0.2 * Math.cos(rad(4 * hbar - 63))
  const dTheta = 30 * Math.exp(-(((hbar - 275) / 25) ** 2))
  const RC = 2 * Math.sqrt(Cbar ** 7 / (Cbar ** 7 + 25 ** 7))
  const SL = 1 + (0.015 * (Lbar - 50) ** 2) / Math.sqrt(20 + (Lbar - 50) ** 2)
  const SC = 1 + 0.045 * Cbar
  const SH = 1 + 0.015 * Cbar * T
  const RT = -Math.sin(rad(2 * dTheta)) * RC
  const l = dL / SL
  const c = dC / SC
  const h = dH / SH
  return Math.sqrt(l * l + c * c + h * h + RT * c * h)
}

/** CIEDE2000 between two `#RRGGBB` colours (case-insensitive). */
export function deltaE2000(a: string, b: string): number {
  return deltaE2000Lab(hexToLab(a), hexToLab(b))
}

/** The palette colour closest to `hex` by ΔE2000 (ties: earlier palette entry). */
export function nearestPaletteName(hex: string): PaletteId {
  let best = IDENTITY_PALETTE[0]
  let bestE = Infinity
  for (const p of IDENTITY_PALETTE) {
    const e = deltaE2000(hex, p.hex)
    if (e < bestE) {
      best = p
      bestE = e
    }
  }
  return best.id
}

// ---------------------------------------------------------------- input and resolution

/** A palette id (case-insensitive) or `#RRGGBB`; the hex comes back uppercase with its nearest palette name. */
export function parseColorInput(
  input: unknown,
): { ok: true; color: { hex: string; name: PaletteId } } | { ok: false; message: string } {
  if (typeof input === 'string') {
    const text = input.trim()
    const id = text.toLowerCase()
    const entry = IDENTITY_PALETTE.find((p) => p.id === id)
    if (entry) return { ok: true, color: { hex: entry.hex, name: entry.id } }
    if (HEX_RE.test(text)) {
      const hex = text.toUpperCase()
      return { ok: true, color: { hex, name: nearestPaletteName(hex) } }
    }
  }
  return {
    ok: false,
    message: `colour ${JSON.stringify(input) ?? String(input)} must be a palette colour (${IDENTITY_PALETTE.map((p) => p.id).join(', ')}) or #RRGGBB`,
  }
}

/** The stored colour of a node, normalised; null when absent or unreadable (the node then gets a default). */
function storedColor(node: unknown): { hex: string; name: PaletteId } | null {
  const director = isObj(node) ? node.director : undefined
  const color = isObj(director) ? director.color : undefined
  if (!isObj(color) || typeof color.hex !== 'string' || !HEX_RE.test(color.hex)) return null
  const hex = color.hex.toUpperCase()
  return { hex, name: isPaletteId(color.name) ? color.name : nearestPaletteName(hex) }
}

/**
 * One resolved identity colour per character, in `content.nodes` order. Explicit colours win; every character
 * without one gets the first palette entry no explicit or earlier default colour uses; once all 10 are taken the
 * palette cycles in order. Deterministic: removing or reordering an earlier character can shift later defaults,
 * setting a colour pins it.
 */
export function characterColors(doc: DirectorDocument): Map<string, ResolvedColor> {
  const nodes = (Array.isArray(doc?.content?.nodes) ? doc.content.nodes : []).filter(
    (n) => isObj(n) && n.type === 'character' && typeof n.id === 'string',
  )
  const explicit = new Map<string, { hex: string; name: PaletteId }>()
  for (const n of nodes) {
    const c = storedColor(n)
    if (c) explicit.set(n.id, c)
  }
  const used = new Set<PaletteId>([...explicit.values()].map((c) => c.name))
  let cycle = 0
  const out = new Map<string, ResolvedColor>()
  for (const n of nodes) {
    if (out.has(n.id)) continue
    const set = explicit.get(n.id)
    if (set) {
      out.set(n.id, { nodeId: n.id, hex: set.hex, name: set.name, source: 'set' })
      continue
    }
    let entry = IDENTITY_PALETTE.find((p) => !used.has(p.id))
    if (entry) used.add(entry.id)
    else entry = IDENTITY_PALETTE[cycle++ % IDENTITY_PALETTE.length]
    out.set(n.id, { nodeId: n.id, hex: entry.hex, name: entry.id, source: 'default' })
  }
  return out
}
