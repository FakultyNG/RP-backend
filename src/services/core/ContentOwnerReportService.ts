import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Types } from 'mongoose'
import env from '../../env'
import { VideoModel } from '../../models/videos.model'
import { LiveModel } from '../../models/lives.model'
import { SeasonModel } from '../../models/seasons.model'
import { ContentOwnerReportDeliveryModel } from '../../models/contentOwnerReportDelivery.model'
import { RevenueReconciliationService } from './RevenueReconciliationService'
import { OperationalError } from '../../utils/OperationalError'
import { sendTransactionalEmail } from '../../utils/emailer'

export type OwnerReportFrequency = 'daily' | 'weekly' | 'monthly'
export type OwnerReportKind = 'video' | 'live'

const escapeHtml = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')

const addFrequency = (from: Date, frequency: OwnerReportFrequency) => {
  const next = new Date(from)
  if (frequency === 'daily') next.setUTCDate(next.getUTCDate() + 1)
  if (frequency === 'weekly') next.setUTCDate(next.getUTCDate() + 7)
  if (frequency === 'monthly') next.setUTCMonth(next.getUTCMonth() + 1)
  return next
}

const reportPeriodStart = (end: Date, frequency: OwnerReportFrequency) => {
  const start = new Date(end)
  if (frequency === 'daily') start.setUTCDate(start.getUTCDate() - 1)
  if (frequency === 'weekly') start.setUTCDate(start.getUTCDate() - 7)
  if (frequency === 'monthly') start.setUTCMonth(start.getUTCMonth() - 1)
  return start
}

const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

export class ContentOwnerReportService {
  static reportLink = (kind: OwnerReportKind, contentId: string, version: number) => {
    const payload = `${kind}:${contentId}:${version}`
    const signature = createHmac('sha256', env.JWT_SECRET).update(payload).digest('base64url')
    return `${env.PUBLIC_SHARE_ORIGIN}/content-reports/${kind}/${contentId}.${signature}`
  }

  private static parseToken = (kind: OwnerReportKind, token: string) => {
    const separator = token.indexOf('.')
    const contentId = token.slice(0, separator)
    const signature = token.slice(separator + 1)
    if (separator < 1 || !Types.ObjectId.isValid(contentId)) {
      throw new OperationalError('Invalid content report link', 404)
    }
    return { kind, contentId, signature }
  }

  private static getTarget = async (kind: OwnerReportKind, contentId: string) => {
    if (!Types.ObjectId.isValid(contentId))
      throw new OperationalError('Invalid content identifier', 400)
    const target =
      kind === 'live' ? await LiveModel.findById(contentId) : await VideoModel.findById(contentId)
    if (!target) throw new OperationalError('Content report was not found', 404)
    return target
  }

  private static verifyToken = async (kind: OwnerReportKind, token: string) => {
    const { contentId, signature } = this.parseToken(kind, token)
    const target: any = await this.getTarget(kind, contentId)
    const expected =
      this.reportLink(kind, contentId, Number(target.ownerReportTokenVersion ?? 1))
        .split('.')
        .pop() ?? ''
    const actualBuffer = Buffer.from(signature)
    const expectedBuffer = Buffer.from(expected)
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      throw new OperationalError('This content report link has been revoked', 403)
    }
    return { target, contentId }
  }

  private static videoIds = async (videoId: string) => {
    const seasons = await SeasonModel.find({ video: videoId }).select('_id').lean()
    return [videoId, ...seasons.map(season => season._id.toString())]
  }

  static analytics = async (
    kind: OwnerReportKind,
    contentId: string,
    range?: { from?: Date; to?: Date },
  ) => {
    const target: any = await this.getTarget(kind, contentId)
    if (kind === 'live') {
      return {
        content: { id: contentId, title: target.title, type: 'live' },
        period: range ?? {},
        summary: this.emptySummary(),
        currencies: [],
      }
    }
    const ids = await this.videoIds(contentId)
    const rows = await RevenueReconciliationService.contentTransactions(ids)
    const from = range?.from
    const to = range?.to
    const filtered = rows.filter(
      row =>
        (!from || new Date(row.purchasedAt) >= from) && (!to || new Date(row.purchasedAt) <= to),
    )
    const byCurrency = new Map<string, any>()
    for (const row of filtered) {
      if (row.status !== 'verified') continue
      const currency = row.currency || 'UNKNOWN'
      const current = byCurrency.get(currency) ?? {
        currency,
        sales: 0,
        gross: 0,
        tax: 0,
        storeFees: 0,
        distributable: 0,
        ownerNet: 0,
        providers: { apple: 0, google: 0 },
      }
      const accounting = row.accounting ?? {}
      current.sales += 1
      current.gross = round(current.gross + Number(accounting.grossAmount ?? 0))
      current.tax = round(current.tax + Number(accounting.taxAmount ?? 0))
      current.storeFees = round(current.storeFees + Number(accounting.storeFeeAmount ?? 0))
      current.distributable = round(
        current.distributable + Number(accounting.distributableAmount ?? 0),
      )
      current.ownerNet = round(current.ownerNet + Number(accounting.distributableAmount ?? 0) * 0.5)
      current.providers[row.provider] = (current.providers[row.provider] ?? 0) + 1
      byCurrency.set(currency, current)
    }
    const currencies = Array.from(byCurrency.values())
    const singleCurrency = currencies.length === 1 ? currencies[0] : null
    return {
      content: { id: contentId, title: target.title, type: target.type },
      period: { from: from ?? null, to: to ?? new Date() },
      summary: {
        sales: currencies.reduce((sum, row) => sum + row.sales, 0),
        gross: singleCurrency?.gross ?? null,
        distributable: singleCurrency?.distributable ?? null,
        ownerNet: singleCurrency?.ownerNet ?? null,
      },
      currencies,
    }
  }

  private static emptySummary = () => ({ sales: 0, gross: 0, distributable: 0, ownerNet: 0 })

  static regenerateLink = async (kind: OwnerReportKind, contentId: string) => {
    const Model: any = kind === 'live' ? LiveModel : VideoModel
    const target = await Model.findByIdAndUpdate(
      contentId,
      { $inc: { ownerReportTokenVersion: 1 } },
      { new: true },
    )
    if (!target) throw new OperationalError('Content was not found', 404)
    return this.reportLink(kind, contentId, target.ownerReportTokenVersion)
  }

  static deliveries = async (kind: OwnerReportKind, contentId: string) =>
    ContentOwnerReportDeliveryModel.find({ contentKind: kind, contentId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean()

  static sendReport = async (
    kind: OwnerReportKind,
    contentId: string,
    frequency: OwnerReportFrequency | 'manual' = 'manual',
  ) => {
    const target: any = await this.getTarget(kind, contentId)
    if (!target.licensorEmail) throw new OperationalError('Add a licensor email first', 400)
    const end = new Date()
    const effective = frequency === 'manual' ? (target.ownerReportFrequency ?? 'weekly') : frequency
    const start =
      frequency === 'manual'
        ? new Date(end.getTime() - 30 * 86_400_000)
        : reportPeriodStart(end, effective)
    const idempotencyKey =
      frequency === 'manual'
        ? `${kind}:${contentId}:manual:${target.licensorEmail}:${randomUUID()}`
        : `${kind}:${contentId}:${target.licensorEmail}:${effective}:${end.toISOString().slice(0, 13)}`
    const log = await ContentOwnerReportDeliveryModel.findOneAndUpdate(
      { idempotencyKey },
      {
        $setOnInsert: {
          contentId,
          contentKind: kind,
          recipient: target.licensorEmail,
          frequency,
          periodStart: start,
          periodEnd: end,
          status: 'pending',
          idempotencyKey,
        },
      },
      { upsert: true, new: true },
    )
    if (log.status === 'sent') return { recipient: target.licensorEmail, status: 'already_sent' }
    try {
      const report = await this.analytics(kind, contentId, { from: start, to: end })
      const link = this.reportLink(kind, contentId, Number(target.ownerReportTokenVersion ?? 1))
      const body = `<div style="font-family:Arial,sans-serif;max-width:680px;margin:auto;color:#18181b"><h1 style="color:#dc2626">${escapeHtml(report.content.title)}</h1><p>Content sales report for the latest ${effective} period.</p><p><strong>${report.summary.sales}</strong> sales<br><strong>${report.summary.gross ?? 'See currency breakdown'}</strong> gross<br><strong>${report.summary.distributable ?? 'See currency breakdown'}</strong> distributable<br><strong>${report.summary.ownerNet ?? 'See currency breakdown'}</strong> licensor share (50% of distributable)</p><p><a href="${link}" style="display:inline-block;background:#dc2626;color:white;padding:12px 18px;border-radius:8px;text-decoration:none">View live report</a></p><p style="font-size:12px;color:#71717a">Read-only link. The licensor share is calculated after store fees, taxes, refunds and chargebacks recorded in Reeplay reconciliation. Amounts in different currencies are never combined.</p></div>`
      await sendTransactionalEmail({
        to: target.licensorEmail,
        subject: `${target.title} content sales report`,
        html: body,
      })
      await ContentOwnerReportDeliveryModel.updateOne(
        { _id: log._id },
        { $set: { status: 'sent', sentAt: new Date() }, $unset: { error: 1 } },
      )
      return { recipient: target.licensorEmail, status: 'sent' }
    } catch (error: any) {
      await ContentOwnerReportDeliveryModel.updateOne(
        { _id: log._id },
        { $set: { status: 'failed', error: String(error?.message ?? error).slice(0, 500) } },
      )
      return { recipient: target.licensorEmail, status: 'failed' }
    }
  }

  static processDueReports = async () => {
    const now = new Date()
    let count = 0
    for (const [kind, Model] of [
      ['video', VideoModel],
      ['live', LiveModel],
    ] as const) {
      const due: any[] = await (Model as any)
        .find({
          ownerReportEnabled: true,
          licensorEmail: { $exists: true, $nin: [null, ''] },
          ownerReportNextAt: { $lte: now },
        })
        .limit(50)
      for (const target of due) {
        const next = addFrequency(now, target.ownerReportFrequency ?? 'weekly')
        const claimed = await (Model as any).updateOne(
          { _id: target._id, ownerReportNextAt: target.ownerReportNextAt },
          { $set: { ownerReportNextAt: next } },
        )
        if (claimed.modifiedCount !== 1) continue
        count += 1
        await this.sendReport(
          kind,
          target._id.toString(),
          target.ownerReportFrequency ?? 'weekly',
        ).catch(error => console.error(`Content owner report failed for ${target._id}`, error))
      }
    }
    return count
  }

  static publicHtml = async (kind: OwnerReportKind, token: string) => {
    const { contentId } = await this.verifyToken(kind, token)
    const report = await this.analytics(kind, contentId)
    const cards = [
      ['Sales', report.summary.sales],
      ['Gross', report.summary.gross ?? 'See breakdown'],
      ['Distributable', report.summary.distributable ?? 'See breakdown'],
      ['Licensor share', report.summary.ownerNet ?? 'See breakdown'],
    ]
      .map(
        ([label, value]) =>
          `<div class="card"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`,
      )
      .join('')
    const rows = report.currencies
      .map(
        (row: any) =>
          `<tr><td>${escapeHtml(row.currency)}</td><td>${row.sales}</td><td>${row.gross}</td><td>${row.distributable}</td><td>${row.ownerNet}</td></tr>`,
      )
      .join('')
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>${escapeHtml(report.content.title)} sales</title><style>body{margin:0;background:#090b10;color:#f8fafc;font-family:Inter,Arial,sans-serif}.wrap{max-width:900px;margin:auto;padding:32px 20px}.brand{color:#ef4444;font-size:13px;text-transform:uppercase;letter-spacing:.16em}.muted{color:#94a3b8}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:28px 0}.card{background:#151922;border:1px solid #252b37;border-radius:16px;padding:20px}.card strong{display:block;font-size:28px}.card span{display:block;color:#94a3b8;margin-top:6px}table{width:100%;border-collapse:collapse;background:#11141b;border-radius:16px;overflow:hidden}th,td{text-align:left;padding:14px;border-bottom:1px solid #252b37}th{color:#94a3b8;font-size:12px;text-transform:uppercase}@media(max-width:600px){table{font-size:13px}}</style></head><body><main class="wrap"><div class="brand">Reeplay content sales</div><h1>${escapeHtml(report.content.title)}</h1><p class="muted">Read-only live report · licensed share is 50% of the reconciliation distributable figure.</p><section class="grid">${cards}</section><table><thead><tr><th>Currency</th><th>Sales</th><th>Gross</th><th>Distributable</th><th>Licensor share</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="muted">No verified sales yet.</td></tr>'}</tbody></table><p class="muted" style="margin-top:28px;font-size:12px">Distributable values reflect recorded store fees, taxes, refunds and chargebacks. No customer identities are shown.</p></main></body></html>`
  }
}
