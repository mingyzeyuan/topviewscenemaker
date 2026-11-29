// Topview Director: loopback CLI bridge route (FND-07). Token required on every request (D-08).
import { bridgeError, handleBridgeCall, type BridgeResponse } from '../../../src/cliBridge'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// DNS-rebinding defence: a page on another origin that resolves to 127.0.0.1 still sends its own Host.
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/

function reply(response: BridgeResponse): Response {
  return Response.json(response.body, { status: response.status, headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request): Promise<Response> {
  if (!LOOPBACK_HOST.test(request.headers.get('host') ?? '')) {
    return reply(bridgeError(403, 'BRIDGE_FORBIDDEN', 'unexpected Host header'))
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return reply(bridgeError(400, 'BRIDGE_REQUEST_INVALID', 'request body is not valid JSON'))
  }
  return reply(await handleBridgeCall(request.headers.get('authorization'), body))
}
