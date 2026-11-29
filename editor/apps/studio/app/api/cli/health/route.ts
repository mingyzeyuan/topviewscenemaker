// Topview Director: loopback CLI bridge health check (FND-07). Token required.
import { bridgeError, handleBridgeHealth, type BridgeResponse } from '../../../../src/cliBridge'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/

function reply(response: BridgeResponse): Response {
  return Response.json(response.body, { status: response.status, headers: { 'Cache-Control': 'no-store' } })
}

export async function GET(request: Request): Promise<Response> {
  if (!LOOPBACK_HOST.test(request.headers.get('host') ?? '')) {
    return reply(bridgeError(403, 'BRIDGE_FORBIDDEN', 'unexpected Host header'))
  }
  return reply(handleBridgeHealth(request.headers.get('authorization')))
}
