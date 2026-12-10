import { HydratedDocumentFromSchema, InferSchemaType, Schema, model } from 'mongoose'

const accountingSchema = new Schema(
  {
    source: { type: String, enum: ['purchase', 'historical-estimate'], default: 'purchase' },
    pricingSource: {
      type: String,
      enum: ['store', 'regional-catalog', 'reference'],
      default: 'reference',
    },
    currency: { type: String, uppercase: true },
    grossAmount: Number,
    taxAmount: Number,
    taxSource: { type: String, enum: ['provider', 'default', 'manual'], default: 'default' },
    storeFeeAmount: Number,
    distributableAmount: Number,
    reeplayAmount: Number,
    contentOwnerAmount: Number,
    distributorAmount: Number,
    taxPercent: Number,
    storeFeePercent: Number,
    reeplayPercent: Number,
    contentOwnerPercent: Number,
    distributorPercent: Number,
    settingsEffectiveAt: Date,
  },
  { _id: false },
)

const settlementSchema = new Schema(
  {
    source: {
      type: String,
      enum: ['apple-financial-report', 'google-financial-report'],
      required: true,
    },
    currency: { type: String, required: true },
    customerGrossAmount: Number,
    storeFeeAmount: Number,
    taxAmount: Number,
    netProceedsAmount: { type: Number, required: true },
    reportPeriod: String,
    importedAt: { type: Date, default: Date.now },
  },
  { _id: false },
)

const schema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'users', required: true, index: true },
    purchaseIntentId: { type: Schema.Types.ObjectId, ref: 'store_purchase_intents' },
    videoId: { type: Schema.Types.ObjectId, ref: 'videos', required: true },
    seasonId: { type: Schema.Types.ObjectId, ref: 'seasons', default: null },
    provider: { type: String, enum: ['apple', 'google'], required: true },
    transactionId: { type: String, required: true },
    productId: { type: String, required: true },
    purchaseTokenHash: { type: String, select: false, index: true },
    status: { type: String, enum: ['processing', 'verified', 'revoked'], default: 'processing' },
    purchasedAt: { type: Date, required: true },
    storeEnvironment: String,
    storeOrderId: String,
    storefront: String,
    isTestTransaction: { type: Boolean, default: false, index: true },
    classification: {
      type: String,
      enum: ['sale', 'duplicate-active-entitlement'],
      default: 'sale',
      index: true,
    },
    excludeFromRevenue: { type: Boolean, default: false, index: true },
    price: { type: Number, immutable: true },
    currency: { type: String, immutable: true },
    target: { type: String, enum: ['movie', 'season'], immutable: true },
    contentTitle: { type: String, immutable: true },
    contentType: {
      type: String,
      enum: ['movie', 'series', 'music-video', 'skit'],
      immutable: true,
    },
    seasonNumber: { type: Number, immutable: true },
    // The original accounting snapshot is retained, but VAT and allocations
    // may be corrected by an administrator when a store does not expose the
    // tax component on the verified transaction.
    accounting: { type: accountingSchema },
    settlement: settlementSchema,
    rawStorePayload: { type: Schema.Types.Mixed, select: false },
    verifiedAt: Date,
    revokedAt: Date,
    revocationReason: String,
  },
  { timestamps: true },
)

schema.index({ provider: 1, transactionId: 1 }, { unique: true })
schema.index({ userId: 1, createdAt: -1 })
schema.index({ videoId: 1, purchasedAt: -1 })
schema.index({ status: 1, provider: 1, purchasedAt: -1 })
schema.index({ isTestTransaction: 1, classification: 1, purchasedAt: -1 })

export const StorePurchaseModel = model('store_purchases', schema)
export type StorePurchaseSchema = InferSchemaType<typeof schema>
export type StorePurchaseDocument = HydratedDocumentFromSchema<typeof schema>
