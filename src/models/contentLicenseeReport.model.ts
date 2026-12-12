import { InferSchemaType, Schema, model } from 'mongoose'

const schema = new Schema(
  {
    licenseeEmail: { type: String, required: true, unique: true, lowercase: true, trim: true },
    enabled: { type: Boolean, default: true },
    frequency: { type: String, enum: ['daily', 'weekly', 'monthly'], default: 'weekly' },
    timezone: { type: String, default: 'Africa/Lagos' },
    tokenVersion: { type: Number, default: 1 },
    nextAt: Date,
    lastAt: Date,
  },
  { timestamps: true },
)

export const ContentLicenseeReportModel = model('content_licensee_reports', schema)
export type ContentLicenseeReport = InferSchemaType<typeof schema>
