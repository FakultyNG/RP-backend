import { InferSchemaType, Schema, model } from 'mongoose'

const schema = new Schema(
  {
    provider: { type: String, enum: ['apple', 'google'], required: true, index: true },
    transactionDate: { type: Date, required: true, index: true },
    description: { type: String, required: true, trim: true },
    amount: { type: Number, required: true },
    currency: { type: String, required: true, uppercase: true, trim: true },
    entryType: {
      type: String,
      enum: ['gross-credit', 'store-fee', 'tax', 'adjustment'],
      required: true,
    },
    contentScope: {
      type: String,
      enum: ['movie', 'season', 'unknown'],
      default: 'unknown',
      index: true,
    },
    isTestTransaction: { type: Boolean, default: false, index: true },
    source: {
      type: String,
      enum: ['google-play-statement', 'apple-financial-report', 'manual'],
      required: true,
    },
    externalReference: { type: String, required: true, unique: true, immutable: true },
    note: { type: String, default: '' },
    importedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
)

schema.index({ isTestTransaction: 1, provider: 1, transactionDate: -1 })

export const ProviderStatementTransactionModel = model(
  'provider_statement_transactions',
  schema,
)
export type ProviderStatementTransactionSchema = InferSchemaType<typeof schema>
