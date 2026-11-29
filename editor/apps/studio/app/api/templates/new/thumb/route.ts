// Topview Director: the thumbnail of a template literally named `new` (the static `new` segment shadows `[name]`).
import { GET as templateThumb } from '../../[name]/thumb/route'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = (request: Request): Promise<Response> => templateThumb(request, { params: Promise.resolve({ name: 'new' }) })
