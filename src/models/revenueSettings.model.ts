import { InferSchemaType, Schema, model } from 'mongoose'

const percentage = { type: Number, min: 0, max: 100, required: true }

const schema = new Schema(
  {
    key: { type: String, default: 'global', unique: true, immutable: true },
    taxPercent: { ...percentage, default: 0 },
    appleStoreFeePercent: { ...percentage, default: 30 },
    googleStoreFeePercent: { ...percentage, default: 15 },
    reeplayPercent: { ...percentage, default: 100 },
    contentOwnerPercent: { ...percentage, default: 0 },
    distributorPercent: { ...percentage, default: 0 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'users', default: null },
    effectiveAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
)

export const RevenueSettingsModel = model('revenue_settings', schema)
export type RevenueSettingsSchema = InferSchemaType<typeof schema>
