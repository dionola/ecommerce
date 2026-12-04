import type { CollectionConfig } from 'payload'

import { adminOnly } from '../access'
import { auditAfterChange, auditAfterDelete } from '../hooks/audit'

export const Customers: CollectionConfig = {
  slug: 'customers',
  admin: {
    useAsTitle: 'email',
    defaultColumns: ['name', 'email', 'phone', 'createdAt'],
    group: 'Customers',
  },
  access: {
    create: adminOnly,
    read: adminOnly,
    update: adminOnly,
    delete: adminOnly,
  },
  hooks: {
    afterChange: [auditAfterChange('customers')],
    afterDelete: [auditAfterDelete('customers')],
  },
  fields: [
    { name: 'name', type: 'text' },
    { name: 'email', type: 'email', required: true, unique: true, index: true },
    {
      name: 'googleSub',
      type: 'text',
      unique: true,
      index: true,
      admin: { readOnly: true, position: 'sidebar' },
    },
    { name: 'phone', type: 'text' },
    { name: 'consentAt', type: 'date', admin: { position: 'sidebar' } },
    {
      name: 'consentVersion',
      type: 'text',
      admin: { position: 'sidebar', description: 'Policy version accepted at checkout.' },
    },
    { name: 'lastLoginAt', type: 'date', admin: { position: 'sidebar', readOnly: true } },
  ],
  timestamps: true,
}
