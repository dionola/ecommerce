import 'dotenv/config'
import { getPayload } from 'payload'

import config from '../payload.config'
import {
  processMetaEvent,
  receiveAzureMessages,
  receiveMetaMessages,
  receivePubSubMessages,
} from './metaQueue'

const queueUrl = process.env.WEBHOOK_QUEUE_URL
const azure = Boolean(process.env.AZURE_STORAGE_CONNECTION_STRING)
const pubsub = Boolean(process.env.PUBSUB_TOPIC || process.env.PUBSUB_SUBSCRIPTION)
if (!queueUrl && !azure && !pubsub) {
  console.error('WEBHOOK_QUEUE_URL, Azure Storage or Pub/Sub is required')
  process.exit(1)
}

const payload = await getPayload({ config })
let running = true

function stop() {
  running = false
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)

console.info(`[meta worker] polling the ${azure ? 'Azure' : pubsub ? 'Pub/Sub' : 'SQS'} webhook queue`)
while (running) {
  try {
    const onEvent = async (event: Parameters<typeof processMetaEvent>[1]) => {
      await processMetaEvent(payload, event)
      console.info(`[meta worker] processed ${event.channel}:${event.messageId}`)
    }
    if (azure) {
      await receiveAzureMessages(onEvent)
    } else if (pubsub) {
      await receivePubSubMessages(onEvent)
    } else {
      await receiveMetaMessages(queueUrl!, onEvent)
    }
  } catch (error) {
    console.error('[meta worker] receive failed', error)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

await payload.db.destroy?.()
console.info('[meta worker] stopped')
