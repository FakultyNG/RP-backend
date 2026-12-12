import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Types } from 'mongoose'
import env from '../../env'
import { VideoModel } from '../../models/videos.model'
import { LiveModel } from '../../models/lives.model'
import { SeasonModel } from '../../models/seasons.model'
import { ContentOwnerReportDeliveryModel } from '../../models/contentOwnerReportDelivery.model'
import { ContentLicenseeReportModel } from '../../models/contentLicenseeReport.model'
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

const normalizeEmail = (value?: string | null) =>
  String(value ?? '')
    .trim()
    .toLowerCase()

const frequencyRank: Record<OwnerReportFrequency, number> = { daily: 1, weekly: 2, monthly: 3 }

const shortestFrequency = (frequencies: OwnerReportFrequency[]) =>
  frequencies.sort((left, right) => frequencyRank[left] - frequencyRank[right])[0] ?? 'weekly'

export class ContentOwnerReportService {
  static normalizeEmail = normalizeEmail

  private static licenseeLink = (id: string, version: number) => {
    const payload = `licensee:${id}:${version}`
    const signature = createHmac('sha256', env.JWT_SECRET).update(payload).digest('base64url')
    return `${env.PUBLIC_SHARE_ORIGIN}/content-reports/licensee/${id}.${signature}`
  }

  private static parseLicenseeToken = (token: string) => {
    const separator = token.indexOf('.')
    const licenseeId = token.slice(0, separator)
    const signature = token.slice(separator + 1)
    if (separator < 1 || !Types.ObjectId.isValid(licenseeId))
      throw new OperationalError('Invalid content report link', 404)
    return { licenseeId, signature }
  }

  private static getLicensee = async (email: string, create = true) => {
    const licenseeEmail = normalizeEmail(email)
    if (!licenseeEmail) throw new OperationalError('Add a licensor email first', 400)
    if (!create) return ContentLicenseeReportModel.findOne({ licenseeEmail })
    const targets = await this.findTargets(licenseeEmail)
    const frequencies = targets.map(target => target.ownerReportFrequency as OwnerReportFrequency)
    const frequency = shortestFrequency(frequencies)
    const timezone = targets[0]?.ownerReportTimezone ?? 'Africa/Lagos'
    const nextAt = targets.reduce<Date | undefined>((earliest, target) => {
      const value = target.ownerReportNextAt ? new Date(target.ownerReportNextAt) : undefined
      return value && (!earliest || value < earliest) ? value : earliest
    }, undefined)
    return ContentLicenseeReportModel.findOneAndUpdate(
      { licenseeEmail },
      {
        $set: { enabled: targets.length > 0, frequency, timezone },
        $setOnInsert: { licenseeEmail, nextAt: nextAt ?? new Date() },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )
  }

  private static findTargets = async (email: string) => {
    const licenseeEmail = normalizeEmail(email)
    const [videos, lives] = await Promise.all([
      VideoModel.find({
        ownerReportEnabled: true,
        licensorEmail: licenseeEmail,
      }).lean(),
      LiveModel.find({
        ownerReportEnabled: true,
        licensorEmail: licenseeEmail,
      }).lean(),
    ])
    return [
      ...videos.map(target => ({ ...target, __kind: 'video' as const })),
      ...lives.map(target => ({ ...target, __kind: 'live' as const })),
    ] as any[]
  }

  private static verifyLicenseeToken = async (token: string) => {
    const { licenseeId, signature } = this.parseLicenseeToken(token)
    const licensee: any = await ContentLicenseeReportModel.findById(licenseeId)
    if (!licensee || !licensee.enabled)
      throw new OperationalError('Content report was not found', 404)
    const expected =
      this.licenseeLink(licenseeId, Number(licensee.tokenVersion ?? 1))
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
    return licensee
  }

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

  /** Builds one report for every enabled title assigned to the same licensee email. */
  static licenseeAnalytics = async (email: string, range?: { from?: Date; to?: Date }) => {
    const licenseeEmail = normalizeEmail(email)
    const targets = await this.findTargets(licenseeEmail)
    const contents = await Promise.all(
      targets.map(async target => {
        const kind: OwnerReportKind = target.__kind
        return this.analytics(kind, target._id.toString(), range)
      }),
    )
    const byCurrency = new Map<string, any>()
    for (const content of contents) {
      for (const row of content.currencies) {
        const current = byCurrency.get(row.currency) ?? {
          currency: row.currency,
          sales: 0,
          gross: 0,
          tax: 0,
          storeFees: 0,
          distributable: 0,
          ownerNet: 0,
          providers: { apple: 0, google: 0 },
        }
        current.sales += row.sales
        current.gross = round(current.gross + row.gross)
        current.tax = round(current.tax + row.tax)
        current.storeFees = round(current.storeFees + row.storeFees)
        current.distributable = round(current.distributable + row.distributable)
        current.ownerNet = round(current.ownerNet + row.ownerNet)
        current.providers.apple += row.providers.apple ?? 0
        current.providers.google += row.providers.google ?? 0
        byCurrency.set(row.currency, current)
      }
    }
    const currencies = Array.from(byCurrency.values())
    return {
      licensee: { email: licenseeEmail },
      period: { from: range?.from ?? null, to: range?.to ?? new Date() },
      summary: {
        sales: contents.reduce((sum, content) => sum + Number(content.summary.sales ?? 0), 0),
        gross: currencies.length === 1 ? currencies[0].gross : null,
        distributable: currencies.length === 1 ? currencies[0].distributable : null,
        ownerNet: currencies.length === 1 ? currencies[0].ownerNet : null,
      },
      currencies,
      contents,
    }
  }

  private static emptySummary = () => ({ sales: 0, gross: 0, distributable: 0, ownerNet: 0 })

  static regenerateLink = async (kind: OwnerReportKind, contentId: string) => {
    const target: any = await this.getTarget(kind, contentId)
    if (target.licensorEmail) {
      const licensee: any = await this.getLicensee(target.licensorEmail)
      const updated: any = await ContentLicenseeReportModel.findByIdAndUpdate(
        licensee._id,
        { $inc: { tokenVersion: 1 } },
        { new: true },
      )
      return this.licenseeLink(updated._id.toString(), updated.tokenVersion)
    }
    const Model: any = kind === 'live' ? LiveModel : VideoModel
    const updatedTarget = await Model.findByIdAndUpdate(
      contentId,
      { $inc: { ownerReportTokenVersion: 1 } },
      { new: true },
    )
    if (!updatedTarget) throw new OperationalError('Content was not found', 404)
    return this.reportLink(kind, contentId, updatedTarget.ownerReportTokenVersion)
  }

  static deliveries = async (kind: OwnerReportKind, contentId: string) => {
    const target: any = await this.getTarget(kind, contentId)
    if (target.licensorEmail) {
      return ContentOwnerReportDeliveryModel.find({
        licenseeEmail: normalizeEmail(target.licensorEmail),
        reportScope: 'licensee',
      })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean()
    }
    return ContentOwnerReportDeliveryModel.find({ contentKind: kind, contentId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean()
  }

  static sendReport = async (
    kind: OwnerReportKind,
    contentId: string,
    frequency: OwnerReportFrequency | 'manual' = 'manual',
  ) => {
    const target: any = await this.getTarget(kind, contentId)
    if (!target.licensorEmail) throw new OperationalError('Add a licensor email first', 400)
    return this.sendLicenseeReport(target.licensorEmail, kind, contentId, frequency)
  }

  private static sendLicenseeReport = async (
    email: string,
    anchorKind: OwnerReportKind,
    anchorContentId: string,
    frequency: OwnerReportFrequency | 'manual' = 'manual',
  ) => {
    const licensee: any = await this.getLicensee(email)
    const end = new Date()
    const effective = frequency === 'manual' ? (licensee.frequency ?? 'weekly') : frequency
    const start =
      frequency === 'manual'
        ? new Date(end.getTime() - 30 * 86_400_000)
        : reportPeriodStart(end, effective)
    const idempotencyKey =
      frequency === 'manual'
        ? `licensee:${licensee._id}:manual:${licensee.licenseeEmail}:${randomUUID()}`
        : `licensee:${licensee._id}:${licensee.licenseeEmail}:${effective}:${start.toISOString()}`
    const log = await ContentOwnerReportDeliveryModel.findOneAndUpdate(
      { idempotencyKey },
      {
        $setOnInsert: {
          contentId: anchorContentId,
          contentKind: anchorKind,
          licenseeReportId: licensee._id,
          licenseeEmail: licensee.licenseeEmail,
          reportScope: 'licensee',
          recipient: licensee.licenseeEmail,
          frequency,
          periodStart: start,
          periodEnd: end,
          status: 'pending',
          idempotencyKey,
        },
      },
      { upsert: true, new: true },
    )
    if (log.status === 'sent') return { recipient: licensee.licenseeEmail, status: 'already_sent' }
    try {
      const report = await this.licenseeAnalytics(licensee.licenseeEmail, { from: start, to: end })
      const link = this.licenseeLink(licensee._id.toString(), Number(licensee.tokenVersion ?? 1))
      const titleRows = report.contents
        .map(
          (content: any) =>
            `<li><strong>${escapeHtml(content.content.title)}</strong>: ${content.summary.sales} sales; ${content.summary.ownerNet ?? 'see currency breakdown'} licensor share</li>`,
        )
        .join('')
      const body = `<div style="font-family:Arial,sans-serif;max-width:680px;margin:auto;color:#18181b"><h1 style="color:#dc2626">Reeplay content sales report</h1><p>Report for all content assigned to this licensee for the latest ${effective} period.</p><p><strong>${report.summary.sales}</strong> total sales<br><strong>${report.summary.gross ?? 'See currency breakdown'}</strong> gross<br><strong>${report.summary.distributable ?? 'See currency breakdown'}</strong> distributable<br><strong>${report.summary.ownerNet ?? 'See currency breakdown'}</strong> licensor share (50% of distributable)</p><ul>${titleRows || '<li>No assigned titles</li>'}</ul><p><a href="${link}" style="display:inline-block;background:#dc2626;color:white;padding:12px 18px;border-radius:8px;text-decoration:none">View live report</a></p><p style="font-size:12px;color:#71717a">Read-only link. The licensor share is calculated after store fees, taxes, refunds and chargebacks recorded in Reeplay reconciliation. Amounts in different currencies are never combined.</p></div>`
      await sendTransactionalEmail({
        to: licensee.licenseeEmail,
        subject: `Reeplay content sales report`,
        html: body,
      })
      await ContentOwnerReportDeliveryModel.updateOne(
        { _id: log._id },
        { $set: { status: 'sent', sentAt: new Date() }, $unset: { error: 1 } },
      )
      return { recipient: licensee.licenseeEmail, status: 'sent' }
    } catch (error: any) {
      await ContentOwnerReportDeliveryModel.updateOne(
        { _id: log._id },
        { $set: { status: 'failed', error: String(error?.message ?? error).slice(0, 500) } },
      )
      return { recipient: licensee.licenseeEmail, status: 'failed' }
    }
  }

  static processDueReports = async () => {
    const now = new Date()
    let count = 0
    const [videos, lives] = await Promise.all([
      VideoModel.find({
        ownerReportEnabled: true,
        licensorEmail: { $exists: true, $nin: [null, ''] },
      }).lean(),
      LiveModel.find({
        ownerReportEnabled: true,
        licensorEmail: { $exists: true, $nin: [null, ''] },
      }).lean(),
    ])
    const grouped = new Map<string, any[]>()
    for (const target of [
      ...videos.map(target => ({ ...target, __kind: 'video' as const })),
      ...lives.map(target => ({ ...target, __kind: 'live' as const })),
    ] as any[]) {
      const email = normalizeEmail(target.licensorEmail)
      const list = grouped.get(email) ?? []
      list.push(target)
      grouped.set(email, list)
    }
    for (const [email, targets] of grouped) {
      const licensee: any = await this.getLicensee(email)
      const nextAt = licensee.nextAt ? new Date(licensee.nextAt) : now
      if (nextAt > now) continue
      const claimedNext = addFrequency(now, licensee.frequency ?? 'weekly')
      const claimed = await ContentLicenseeReportModel.updateOne(
        { _id: licensee._id, nextAt: licensee.nextAt },
        { $set: { nextAt: claimedNext, lastAt: now } },
      )
      if (claimed.modifiedCount !== 1) continue
      const anchor = targets[0]
      const anchorKind: OwnerReportKind = anchor.__kind
      count += 1
      await this.sendLicenseeReport(
        email,
        anchorKind,
        anchor._id.toString(),
        licensee.frequency ?? 'weekly',
      ).catch(error => console.error(`Content owner report failed for ${email}`, error))
      await Promise.all(
        targets.map(target => {
          const Model: any = target.__kind === 'video' ? VideoModel : LiveModel
          return Model.updateOne(
            { _id: target._id },
            { $set: { ownerReportNextAt: claimedNext, ownerReportLastAt: now } },
          )
        }),
      )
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

  static publicLicenseeHtml = async (token: string) => {
    const licensee: any = await this.verifyLicenseeToken(token)
    const report = await this.licenseeAnalytics(licensee.licenseeEmail)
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
    const rows = report.contents
      .flatMap((content: any) =>
        content.currencies.map(
          (row: any) =>
            `<tr><td>${escapeHtml(content.content.title)}</td><td>${escapeHtml(content.content.type)}</td><td>${escapeHtml(row.currency)}</td><td>${row.sales}</td><td>${row.gross}</td><td>${row.distributable}</td><td>${row.ownerNet}</td></tr>`,
        ),
      )
      .join('')
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>Reeplay content sales</title><style>body{margin:0;background:#090b10;color:#f8fafc;font-family:Inter,Arial,sans-serif}.wrap{max-width:1100px;margin:auto;padding:32px 20px}.brand{color:#ef4444;font-size:13px;text-transform:uppercase;letter-spacing:.16em}.muted{color:#94a3b8}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:28px 0}.card{background:#151922;border:1px solid #252b37;border-radius:16px;padding:20px}.card strong{display:block;font-size:28px}.card span{display:block;color:#94a3b8;margin-top:6px}table{width:100%;border-collapse:collapse;background:#11141b;border-radius:16px;overflow:hidden}th,td{text-align:left;padding:12px;border-bottom:1px solid #252b37}th{color:#94a3b8;font-size:12px;text-transform:uppercase}@media(max-width:700px){table{display:block;overflow-x:auto;white-space:nowrap;font-size:13px}}</style></head><body><main class="wrap"><div class="brand">Reeplay content sales</div><h1>Licensee report</h1><p class="muted">Read-only report for all assigned titles · licensed share is 50% of the reconciliation distributable figure.</p><section class="grid">${cards}</section><table><thead><tr><th>Title</th><th>Type</th><th>Currency</th><th>Sales</th><th>Gross</th><th>Distributable</th><th>Licensor share</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="muted">No verified sales yet.</td></tr>'}</tbody></table><p class="muted" style="margin-top:28px;font-size:12px">Amounts in different currencies are intentionally kept separate. No customer identities are shown.</p></main></body></html>`
  }
}
