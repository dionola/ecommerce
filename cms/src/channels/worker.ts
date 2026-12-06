import 'dotenv/config'
import { getPayload } from 'payload'

import config from '../payload.config'
import { processMetaEvent, receiveMetaMessages } from './metaQueue'

const queueUrl = process.env.WEBHOOK_QUEUE_URL
if (!queueUrl) {
  console.error('WEBHOOK_QUEUE_URL is required to run the Meta channel worker')
  process.exit(1)
}

const payload = await getPayload({ config })
let running = true

function stop() {
  running = false
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)

console.info('[meta worker] polling the webhook queue')
while (running) {
  try {
    await receiveMetaMessages(queueUrl, async (event) => {
      await processMetaEvent(payload, event)
      console.info(`[meta worker] processed ${event.channel}:${event.messageId}`)
    })
  } catch (error) {
    console.error('[meta worker] receive failed', error)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

await payload.db.destroy?.()
console.info('[meta worker] stopped')
