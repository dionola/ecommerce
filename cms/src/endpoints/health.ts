import type { PayloadRequest } from 'payload'

export async function healthEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    await req.payload.count({ collection: 'users', overrideAccess: true })
    return Response.json({
      status: 'ok',
      service: 'cms',
      database: 'up',
      time: new Date().toISOString(),
    })
  } catch {
    return Response.json(
      { status: 'error', service: 'cms', database: 'down' },
      { status: 503 },
    )
  }
}
