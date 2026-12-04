import 'dotenv/config'

import { getPayload } from 'payload'

import config from '../payload.config'
import { applyStorefrontDefaults } from './storefront'

const payload = await getPayload({ config })
await applyStorefrontDefaults(payload)
console.log('Applied dionola storefront defaults')
process.exit(0)
