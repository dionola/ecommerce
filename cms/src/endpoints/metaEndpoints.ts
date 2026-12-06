import type { PayloadRequest } from 'payload'

import { handleMetaWebhook, verifyChallenge } from '../channels/metaWebhook'

export async function metaVerifyEndpoint(req: PayloadRequest): Promise<Response> {
  const challenge = verifyChallenge(req)
  if (!challenge) return Response.json({ error: 'Verification failed' }, { status: 403 })
  return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
}

export async function metaWebhookEndpoint(req: PayloadRequest): Promise<Response> {
  const raw = (await req.text?.()) ?? ''
  const result = await handleMetaWebhook(req.payload, req, req.headers, raw)
  if (!result.ok) return Response.json(result, { status: result.status ?? 401 })
  return Response.json(result)
}
