import { HydratedDocumentFromSchema, InferSchemaType, Schema, model } from 'mongoose'

const schema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'users', required: true, index: true },
    videoId: { type: Schema.Types.ObjectId, ref: 'videos', required: true },
    seasonId: { type: Schema.Types.ObjectId, ref: 'seasons', default: null },
    provider: { type: String, enum: ['apple', 'google'], required: true },
    target: { type: String, enum: ['movie', 'season'], required: true },
    productId: { type: String, required: true },
    accountToken: { type: String, index: true, sparse: true },
    status: {
      type: String,
      enum: ['pending', 'verified', 'cancelled'],
      default: 'pending',
      index: true,
    },
    expiresAt: { type: Date, required: true },
    transactionId: String,
    verifiedAt: Date,
  },
  { timestamps: true },
)

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: '_storePurchaseIntentExpiry' })
schema.index({ userId: 1, provider: 1, productId: 1, createdAt: -1 })

export const StorePurchaseIntentModel = model('store_purchase_intents', schema)
export type StorePurchaseIntentSchema = InferSchemaType<typeof schema>
export type StorePurchaseIntentDocument = HydratedDocumentFromSchema<typeof schema>
