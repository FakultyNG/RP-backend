import { Schema, model } from 'mongoose'

const schema = new Schema(
  {
    provider: { type: String, enum: ['apple'], required: true },
    notificationId: { type: String, required: true },
    notificationType: String,
    environment: String,
    transactionId: String,
    outcome: { type: String, enum: ['ignored', 'recorded', 'revoked'], required: true },
    processedAt: { type: Date, default: Date.now, required: true },
  },
  { timestamps: true },
)

schema.index({ provider: 1, notificationId: 1 }, { unique: true })

export const StoreNotificationModel = model('store_notifications', schema)
