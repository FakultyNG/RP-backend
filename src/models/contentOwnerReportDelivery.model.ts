import { InferSchemaType, Schema, model } from 'mongoose'

const schema = new Schema(
  {
    contentId: { type: Schema.Types.ObjectId, ref: 'videos', required: false, index: true },
    contentKind: { type: String, enum: ['video', 'live'], required: false },
    licenseeReportId: { type: Schema.Types.ObjectId, ref: 'content_licensee_reports', index: true },
    licenseeEmail: { type: String, lowercase: true, trim: true, index: true },
    reportScope: { type: String, enum: ['content', 'licensee'], default: 'content' },
    recipient: { type: String, required: true, lowercase: true, trim: true },
    frequency: { type: String, enum: ['daily', 'weekly', 'monthly', 'manual'], required: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    status: { type: String, enum: ['pending', 'sent', 'failed'], required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    sentAt: Date,
    error: String,
  },
  { timestamps: true },
)

export const ContentOwnerReportDeliveryModel = model('content_owner_report_deliveries', schema)
export type ContentOwnerReportDelivery = InferSchemaType<typeof schema>
