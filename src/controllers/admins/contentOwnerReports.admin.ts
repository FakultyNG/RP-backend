import { isValidObjectId } from 'mongoose'
import { VideoModel } from '../../models/videos.model'
import { LiveModel } from '../../models/lives.model'
import {
  ContentOwnerReportService,
  OwnerReportKind,
} from '../../services/core/ContentOwnerReportService'
import { Catch } from '../../utils/Catch'
import { OperationalError } from '../../utils/OperationalError'
import { sendResponse } from '../../utils/responder'

const kindOf = (value: string): OwnerReportKind => {
  if (value === 'video' || value === 'live') return value
  throw new OperationalError('Content kind must be video or live', 400)
}

export class ContentOwnerReportsController {
  static updateSettings = Catch.async(async ({ params, body }, res) => {
    const kind = kindOf(params.kind)
    if (!isValidObjectId(params.id)) throw new OperationalError('Invalid content identifier', 400)
    const Model: any = kind === 'live' ? LiveModel : VideoModel
    const updates: Record<string, unknown> = {}
    if (body.licensorEmail !== undefined)
      updates.licensorEmail =
        String(body.licensorEmail || '')
          .trim()
          .toLowerCase() || null
    if (body.ownerReportEnabled !== undefined)
      updates.ownerReportEnabled = Boolean(body.ownerReportEnabled)
    if (body.ownerReportFrequency !== undefined) {
      if (!['daily', 'weekly', 'monthly'].includes(body.ownerReportFrequency))
        throw new OperationalError('Invalid report frequency', 400)
      updates.ownerReportFrequency = body.ownerReportFrequency
    }
    if (body.ownerReportTimezone !== undefined)
      updates.ownerReportTimezone = String(body.ownerReportTimezone || 'Africa/Lagos').trim()
    if (updates.ownerReportEnabled === true && !updates.licensorEmail) {
      const current: any = await Model.findById(params.id).select('licensorEmail')
      if (!current?.licensorEmail && !updates.licensorEmail)
        throw new OperationalError('Add a licensor email before enabling reports', 400)
    }
    const current: any = await Model.findById(params.id)
    if (!current) throw new OperationalError('Content was not found', 404)
    const nextEnabled =
      updates.ownerReportEnabled !== undefined
        ? updates.ownerReportEnabled
        : current.ownerReportEnabled
    const nextEmail =
      updates.licensorEmail !== undefined ? updates.licensorEmail : current.licensorEmail
    updates.ownerReportNextAt = nextEnabled && nextEmail ? new Date() : null
    const updated = await Model.findByIdAndUpdate(
      params.id,
      { $set: updates },
      { new: true },
    ).select(
      'licensorEmail ownerReportEnabled ownerReportFrequency ownerReportTimezone ownerReportNextAt ownerReportLastAt ownerReportTokenVersion',
    )
    sendResponse({ res, message: 'Content owner reporting settings updated', data: updated })
  })

  static preview = Catch.async(async ({ params }, res) => {
    const kind = kindOf(params.kind)
    sendResponse({
      res,
      message: 'Content owner report fetched',
      data: await ContentOwnerReportService.analytics(kind, params.id),
    })
  })

  static regenerateLink = Catch.async(async ({ params }, res) => {
    const kind = kindOf(params.kind)
    sendResponse({
      res,
      message: 'Content owner report link regenerated',
      data: { link: await ContentOwnerReportService.regenerateLink(kind, params.id) },
    })
  })

  static sendReport = Catch.async(async ({ params }, res) => {
    const kind = kindOf(params.kind)
    sendResponse({
      res,
      message: 'Content owner report sent',
      data: await ContentOwnerReportService.sendReport(kind, params.id),
    })
  })

  static deliveries = Catch.async(async ({ params }, res) => {
    const kind = kindOf(params.kind)
    sendResponse({
      res,
      message: 'Content owner report deliveries fetched',
      data: await ContentOwnerReportService.deliveries(kind, params.id),
    })
  })
}
