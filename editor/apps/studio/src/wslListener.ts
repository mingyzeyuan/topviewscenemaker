// Topview Director: bridge-only HTTP listener on the WSL vNIC (server only; FND-07, D-08).
// Studio itself stays on 127.0.0.1. This listener binds only the `vEthernet (WSL*)` IPv4
// address, serves only the bridge endpoints, and refuses callers outside that subnet.
// The adapter exists only while WSL runs and its address can change, so it rescans every 10 s.
import http from 'node:http'
import { networkInterfaces } from 'node:os'
import { bridgeError, ensureBridgeToken, handleBridgeCall, handleBridgeHealth, type BridgeResponse } from './cliBridge'

const MAX_BODY_BYTES = 64 * 1024 * 1024
const SCAN_INTERVAL_MS = 10_000

interface WslInterface { address: string, cidr: string }

interface ListenerState {
  server: http.Server | null
  address: string | null
  cidr: string | null
  timer: NodeJS.Timeout | null
  lastWarning: string | null
}

// Kept on globalThis so dev HMR re-running register() does not bind twice (EADDRINUSE).
const holder = globalThis as unknown as { __topviewWslBridge?: ListenerState }

function findWslInterface(): WslInterface | null {
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    if (!/^vEthernet \(WSL/.test(name)) continue
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.cidr) return { address: entry.address, cidr: entry.cidr }
    }
  }
  return null
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = ((value << 8) | octet) >>> 0
  }
  return value
}

function inSubnet(ip: string, cidr: string): boolean {
  const [base, bitsText] = cidr.split('/')
  const bits = Number(bitsText)
  const ipValue = ipv4ToInt(ip)
  const baseValue = ipv4ToInt(base)
  if (ipValue === null || baseValue === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return ((ipValue & mask) >>> 0) === ((baseValue & mask) >>> 0)
}

function send(res: http.ServerResponse, response: BridgeResponse, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(response.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders })
  res.end(JSON.stringify(response.body))
}

function handler(state: ListenerState) {
  return (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')
    if (!state.cidr || !inSubnet(remote, state.cidr)) {
      req.resume()
      send(res, bridgeError(403, 'BRIDGE_FORBIDDEN', 'caller is not on the WSL network'))
      return
    }
    const pathname = (req.url ?? '').split('?')[0]
    const authorization = req.headers.authorization ?? null
    if (req.method === 'GET' && pathname === '/api/cli/health') {
      req.resume()
      send(res, handleBridgeHealth(authorization))
      return
    }
    if (req.method !== 'POST' || pathname !== '/api/cli') {
      req.resume()
      send(res, bridgeError(404, 'BRIDGE_REQUEST_INVALID', 'only POST /api/cli and GET /api/cli/health are served here'))
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let rejected = false
    req.on('data', (chunk: Buffer) => {
      if (rejected) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        rejected = true
        chunks.length = 0
        send(res, bridgeError(413, 'BRIDGE_REQUEST_INVALID', 'request body is too large'), { Connection: 'close' })
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (rejected) return
      let body: unknown
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        send(res, bridgeError(400, 'BRIDGE_REQUEST_INVALID', 'request body is not valid JSON'))
        return
      }
      handleBridgeCall(authorization, body).then(
        (response) => send(res, response),
        (error: unknown) => {
          console.warn('[bridge] request failed:', error instanceof Error ? error.message : String(error))
          send(res, bridgeError(500, 'BRIDGE_SPAWN_FAILED', 'bridge request failed'))
        },
      )
    })
  }
}

function warnOnce(state: ListenerState, message: string): void {
  if (state.lastWarning === message) return
  state.lastWarning = message
  console.warn(`[bridge] ${message}`)
}

function closeServer(state: ListenerState): void {
  state.server?.close()
  state.server = null
  state.address = null
  state.cidr = null
}

function scan(state: ListenerState, port: number): void {
  const found = findWslInterface()
  if (found && state.server && found.address === state.address) {
    state.cidr = found.cidr
    return
  }
  if (state.server) closeServer(state)
  if (!found) return
  const server = http.createServer(handler(state))
  state.server = server
  state.address = found.address
  state.cidr = found.cidr
  server.on('error', (error: NodeJS.ErrnoException) => {
    warnOnce(state, `cannot listen on ${found.address}:${port} (${error.code ?? error.message}); retrying`)
    if (state.server === server) closeServer(state)
  })
  server.listen(port, found.address, () => {
    state.lastWarning = null
  })
}

export function startWslListener(): void {
  if (holder.__topviewWslBridge?.timer) return
  const state: ListenerState = { server: null, address: null, cidr: null, timer: null, lastWarning: null }
  holder.__topviewWslBridge = state
  const port = Number(process.env.TOPVIEW_BRIDGE_PORT) || 3002
  try {
    // The WSL install script reads this file, so it must exist even before the first request.
    ensureBridgeToken()
  } catch (error) {
    warnOnce(state, `cannot create the bridge token: ${error instanceof Error ? error.message : String(error)}`)
  }
  scan(state, port)
  state.timer = setInterval(() => scan(state, port), SCAN_INTERVAL_MS)
  state.timer.unref()
}
