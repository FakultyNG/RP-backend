import env from '../../env'
import { isValidObjectId } from 'mongoose'
import { StorePurchaseModel } from '../../models/storePurchase.model'
import { OperationalError } from '../../utils/OperationalError'
import { RevenueAccountingService } from './RevenueAccountingService'
import { ProviderStatementTransactionModel } from '../../models/providerStatementTransaction.model'

export type RevenueReportFilters = {
  days?: number
  provider?: 'all' | 'apple' | 'google'
  contentType?: 'all' | 'movie' | 'series' | 'music-video' | 'skit'
  status?: 'all' | 'verified' | 'revoked'
  environment?: 'production' | 'test' | 'all'
  classification?: 'sales' | 'duplicates' | 'all'
}

type MoneyTotals = {
  currency: string
  grossAmount: number
  taxAmount: number
  storeFeeAmount: number
  distributableAmount: number
  reeplayAmount: number
  contentOwnerAmount: number
  distributorAmount: number
}

type PricingEvidence = 'store-confirmed' | 'regional-estimate' | 'reference'

type PricingEvidenceCounts = {
  confirmed: number
  regionalEstimate: number
  reference: number
}

type SettlementTotals = {
  currency: string
  customerGrossAmount: number
  storeFeeAmount: number
  taxAmount: number
  netProceedsAmount: number
}

type StatementTotals = {
  currency: string
  grossCredits: number
  storeFees: number
  taxes: number
  adjustments: number
  netAmount: number
}

const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

const addMoney = (totals: MoneyTotals, accounting: Record<string, number>) => {
  for (const key of [
    'grossAmount',
    'taxAmount',
    'storeFeeAmount',
    'distributableAmount',
    'reeplayAmount',
    'contentOwnerAmount',
    'distributorAmount',
  ] as const) {
    totals[key] = roundMoney(totals[key] + Number(accounting[key] ?? 0))
  }
}

const emptyMoney = (currency: string): MoneyTotals => ({
  currency,
  grossAmount: 0,
  taxAmount: 0,
  storeFeeAmount: 0,
  distributableAmount: 0,
  reeplayAmount: 0,
  contentOwnerAmount: 0,
  distributorAmount: 0,
})

const emptyEvidenceCounts = (): PricingEvidenceCounts => ({
  confirmed: 0,
  regionalEstimate: 0,
  reference: 0,
})

const evidenceFor = (pricingSource?: string): PricingEvidence => {
  if (pricingSource === 'store') return 'store-confirmed'
  if (pricingSource === 'regional-catalog') return 'regional-estimate'
  return 'reference'
}

const incrementEvidence = (counts: PricingEvidenceCounts, evidence: PricingEvidence) => {
  if (evidence === 'store-confirmed') counts.confirmed += 1
  else if (evidence === 'regional-estimate') counts.regionalEstimate += 1
  else counts.reference += 1
}

const addSettlement = (totals: SettlementTotals, settlement: Record<string, number>) => {
  for (const key of [
    'customerGrossAmount',
    'storeFeeAmount',
    'taxAmount',
    'netProceedsAmount',
  ] as const) {
    totals[key] = roundMoney(totals[key] + Number(settlement[key] ?? 0))
  }
}

const emptySettlement = (currency: string): SettlementTotals => ({
  currency,
  customerGrossAmount: 0,
  storeFeeAmount: 0,
  taxAmount: 0,
  netProceedsAmount: 0,
})

const emptyStatement = (currency: string): StatementTotals => ({
  currency,
  grossCredits: 0,
  storeFees: 0,
  taxes: 0,
  adjustments: 0,
  netAmount: 0,
})

const escapeCsv = (value: unknown) => {
  const text = String(value ?? '')
  const safeText = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safeText.replace(/"/g, '""')}"`
}

const normalizeDays = (days?: number) => {
  const numericDays = Number(days ?? 30)
  return Number.isFinite(numericDays) ? Math.min(Math.max(numericDays, 1), 3650) : 30
}

export class RevenueReconciliationService {
  private static buildMatch(filters: RevenueReportFilters) {
    const match: Record<string, unknown> = {}
    const days = normalizeDays(filters.days)
    match.purchasedAt = { $gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) }
    if (filters.provider && filters.provider !== 'all') match.provider = filters.provider
    if (filters.status && filters.status !== 'all') match.status = filters.status
    else match.status = { $in: ['verified', 'revoked'] }
    if (filters.environment === 'test') match.isTestTransaction = true
    else if (!filters.environment || filters.environment === 'production') {
      match.isTestTransaction = { $ne: true }
    }
    if (filters.classification === 'duplicates') {
      match.classification = 'duplicate-active-entitlement'
    } else if (!filters.classification || filters.classification === 'sales') {
      match.classification = { $ne: 'duplicate-active-entitlement' }
    }
    return match
  }

  private static materialize = async (filters: RevenueReportFilters, videoId?: string) => {
    const match = this.buildMatch(filters)
    if (videoId) match.videoId = videoId
    const [settings, purchases] = await Promise.all([
      RevenueAccountingService.getSettings(),
      StorePurchaseModel.find(match)
        .populate('videoId', 'title type')
        .populate('seasonId', 'serial_number')
        .populate('userId', 'email first_name last_name')
        .sort({ purchasedAt: -1 })
        .lean(),
    ])

    return purchases
      .map((purchase: any) => {
        const video =
          purchase.videoId && typeof purchase.videoId === 'object' ? purchase.videoId : null
        const season =
          purchase.seasonId && typeof purchase.seasonId === 'object' ? purchase.seasonId : null
        const user = purchase.userId && typeof purchase.userId === 'object' ? purchase.userId : null
        const videoId = video?._id?.toString() ?? purchase.videoId?.toString()
        const contentType = purchase.contentType ?? video?.type ?? 'movie'
        const title = purchase.contentTitle ?? video?.title ?? 'Removed content'
        const seasonNumber = purchase.seasonNumber ?? season?.serial_number ?? null
        const currency = (purchase.currency || 'USD').toUpperCase()
        const fallbackGross = purchase.seasonId
          ? env.PREMIUM_SEASON_PRICE_USD
          : env.PREMIUM_MOVIE_PRICE_USD
        const grossAmount = Number(purchase.price ?? fallbackGross)
        const storeFeePercent =
          purchase.provider === 'apple'
            ? settings.appleStoreFeePercent
            : settings.googleStoreFeePercent
        const taxAmount = roundMoney(grossAmount * (settings.taxPercent / 100))
        const storeFeeAmount = roundMoney(grossAmount * (storeFeePercent / 100))
        const distributableAmount = roundMoney(
          Math.max(0, grossAmount - taxAmount - storeFeeAmount),
        )
        const estimatedAccounting = {
          source: 'historical-estimate',
          pricingSource:
            purchase.provider === 'apple' && purchase.price !== undefined && purchase.currency
              ? 'store'
              : 'reference',
          grossAmount,
          taxAmount,
          storeFeeAmount,
          distributableAmount,
          reeplayAmount: roundMoney(distributableAmount * (settings.reeplayPercent / 100)),
          contentOwnerAmount: roundMoney(
            distributableAmount * (settings.contentOwnerPercent / 100),
          ),
          distributorAmount: roundMoney(distributableAmount * (settings.distributorPercent / 100)),
          taxPercent: settings.taxPercent,
          storeFeePercent,
          reeplayPercent: settings.reeplayPercent,
          contentOwnerPercent: settings.contentOwnerPercent,
          distributorPercent: settings.distributorPercent,
        }
        const accounting =
          purchase.accounting?.grossAmount !== undefined ? purchase.accounting : estimatedAccounting
        const pricingEvidence = evidenceFor(accounting.pricingSource)

        return {
          id: purchase._id.toString(),
          videoId,
          title,
          contentType,
          seasonNumber,
          user: user
            ? {
                id: user._id.toString(),
                name: [user.first_name, user.last_name].filter(Boolean).join(' '),
                email: user.email ?? '',
              }
            : null,
          provider: purchase.provider,
          status: purchase.status,
          productId: purchase.productId,
          transactionId: purchase.transactionId,
          storeOrderId: purchase.storeOrderId ?? null,
          environment: purchase.storeEnvironment ?? null,
          isTestTransaction: purchase.isTestTransaction === true,
          classification: purchase.classification ?? 'sale',
          storefront: purchase.storefront ?? null,
          purchasedAt: purchase.purchasedAt,
          currency,
          accounting,
          settlement: purchase.settlement ?? null,
          pricingEvidence,
          estimated: accounting.source === 'historical-estimate',
        }
      })
      .filter(
        purchase =>
          purchase.videoId &&
          (!filters.contentType ||
            filters.contentType === 'all' ||
            purchase.contentType === filters.contentType),
      )
  }

  private static statementLedger = async (filters: RevenueReportFilters) => {
    const days = normalizeDays(filters.days)
    const match: Record<string, unknown> = {
      transactionDate: { $gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) },
    }
    if (filters.provider && filters.provider !== 'all') match.provider = filters.provider
    if (filters.environment === 'test') match.isTestTransaction = true
    else if (!filters.environment || filters.environment === 'production') {
      match.isTestTransaction = { $ne: true }
    }
    if (filters.contentType && filters.contentType !== 'all') {
      match.contentScope = filters.contentType === 'series' ? 'season' : filters.contentType
    }

    return ProviderStatementTransactionModel.find(match)
      .sort({ transactionDate: -1, amount: 1 })
      .lean()
  }

  static overview = async (filters: RevenueReportFilters) => {
    const [transactions, statementEntries] = await Promise.all([
      this.materialize(filters),
      this.statementLedger(filters),
    ])
    const totalsByCurrency = new Map<string, MoneyTotals>()
    const confirmedTotalsByCurrency = new Map<string, MoneyTotals>()
    const regionalEstimateTotalsByCurrency = new Map<string, MoneyTotals>()
    const referenceTotalsByCurrency = new Map<string, MoneyTotals>()
    const pricingEvidence = emptyEvidenceCounts()
    const settlementTotalsByCurrency = new Map<string, SettlementTotals>()
    let settledTransactions = 0
    const rows = new Map<string, any>()
    const buyers = new Set<string>()
    const statementTotalsByCurrency = new Map<string, StatementTotals>()

    for (const entry of statementEntries) {
      const currency = entry.currency.toUpperCase()
      const total = statementTotalsByCurrency.get(currency) ?? emptyStatement(currency)
      const amount = roundMoney(entry.amount)
      if (entry.entryType === 'gross-credit') total.grossCredits = roundMoney(total.grossCredits + amount)
      else if (entry.entryType === 'store-fee') total.storeFees = roundMoney(total.storeFees + amount)
      else if (entry.entryType === 'tax') total.taxes = roundMoney(total.taxes + amount)
      else total.adjustments = roundMoney(total.adjustments + amount)
      total.netAmount = roundMoney(total.netAmount + amount)
      statementTotalsByCurrency.set(currency, total)
    }

    for (const transaction of transactions) {
      const key = transaction.videoId
      if (!rows.has(key)) {
        rows.set(key, {
          videoId: transaction.videoId,
          title: transaction.title,
          contentType: transaction.contentType,
          purchases: 0,
          refunds: 0,
          uniqueBuyers: new Set<string>(),
          providers: { apple: 0, google: 0 },
          totalsByCurrency: new Map<string, MoneyTotals>(),
          pricingEvidence: emptyEvidenceCounts(),
          hasHistoricalEstimates: false,
          hasUnconfirmedPricing: false,
        })
      }
      const row = rows.get(key)
      if (transaction.status === 'revoked') row.refunds += 1
      else {
        row.purchases += 1
        row.providers[transaction.provider] += 1
        if (transaction.user?.id) {
          row.uniqueBuyers.add(transaction.user.id)
          buyers.add(transaction.user.id)
        }
        const total = totalsByCurrency.get(transaction.currency) ?? emptyMoney(transaction.currency)
        addMoney(total, transaction.accounting)
        totalsByCurrency.set(transaction.currency, total)
        const evidenceTotals =
          transaction.pricingEvidence === 'store-confirmed'
            ? confirmedTotalsByCurrency
            : transaction.pricingEvidence === 'regional-estimate'
              ? regionalEstimateTotalsByCurrency
              : referenceTotalsByCurrency
        const evidenceTotal =
          evidenceTotals.get(transaction.currency) ?? emptyMoney(transaction.currency)
        addMoney(evidenceTotal, transaction.accounting)
        evidenceTotals.set(transaction.currency, evidenceTotal)
        incrementEvidence(pricingEvidence, transaction.pricingEvidence)
        incrementEvidence(row.pricingEvidence, transaction.pricingEvidence)
        if (transaction.settlement?.currency) {
          const settlementCurrency = transaction.settlement.currency.toUpperCase()
          const settlementTotal =
            settlementTotalsByCurrency.get(settlementCurrency) ??
            emptySettlement(settlementCurrency)
          addSettlement(settlementTotal, transaction.settlement)
          settlementTotalsByCurrency.set(settlementCurrency, settlementTotal)
          settledTransactions += 1
        }
        const rowTotal =
          row.totalsByCurrency.get(transaction.currency) ?? emptyMoney(transaction.currency)
        addMoney(rowTotal, transaction.accounting)
        row.totalsByCurrency.set(transaction.currency, rowTotal)
        row.hasHistoricalEstimates ||= transaction.estimated
        row.hasUnconfirmedPricing ||= transaction.pricingEvidence !== 'store-confirmed'
      }
    }

    const titleRows = Array.from(rows.values())
      .map(row => ({
        ...row,
        uniqueBuyers: row.uniqueBuyers.size,
        totalsByCurrency: Array.from(row.totalsByCurrency.values()),
      }))
      .sort(
        (left, right) => right.purchases - left.purchases || left.title.localeCompare(right.title),
      )

    return {
      periodDays: normalizeDays(filters.days),
      summary: {
        purchases: titleRows.reduce((sum, row) => sum + row.purchases, 0),
        refunds: titleRows.reduce((sum, row) => sum + row.refunds, 0),
        uniqueBuyers: buyers.size,
        purchasedTitles: titleRows.filter(row => row.purchases > 0).length,
        totalsByCurrency: Array.from(totalsByCurrency.values()),
        confirmedTotalsByCurrency: Array.from(confirmedTotalsByCurrency.values()),
        regionalEstimateTotalsByCurrency: Array.from(regionalEstimateTotalsByCurrency.values()),
        referenceTotalsByCurrency: Array.from(referenceTotalsByCurrency.values()),
        pricingEvidence,
        settledTransactions,
        settlementTotalsByCurrency: Array.from(settlementTotalsByCurrency.values()),
        statementTotalsByCurrency: Array.from(statementTotalsByCurrency.values()),
      },
      scope: {
        environment: filters.environment ?? 'production',
        classification: filters.classification ?? 'sales',
      },
      titles: titleRows,
      statementEntries: statementEntries.map(entry => ({
        id: entry._id.toString(),
        provider: entry.provider,
        transactionDate: entry.transactionDate,
        description: entry.description,
        amount: entry.amount,
        currency: entry.currency,
        entryType: entry.entryType,
        contentScope: entry.contentScope,
        isTestTransaction: entry.isTestTransaction,
        source: entry.source,
        note: entry.note,
      })),
    }
  }

  static contentDetail = async (videoId: string, filters: RevenueReportFilters) => {
    if (!isValidObjectId(videoId)) throw new OperationalError('Invalid content identifier', 400)
    const transactions = await this.materialize(filters, videoId)
    const seasons = new Map<
      string,
      { seasonNumber: number | null; purchases: number; refunds: number }
    >()
    for (const transaction of transactions) {
      const key = String(transaction.seasonNumber ?? 'title')
      const season = seasons.get(key) ?? {
        seasonNumber: transaction.seasonNumber,
        purchases: 0,
        refunds: 0,
      }
      if (transaction.status === 'revoked') season.refunds += 1
      else season.purchases += 1
      seasons.set(key, season)
    }
    return {
      content: transactions[0]
        ? {
            videoId,
            title: transactions[0].title,
            contentType: transactions[0].contentType,
          }
        : { videoId, title: 'Content', contentType: 'movie' },
      seasons: Array.from(seasons.values()).sort(
        (left, right) => (left.seasonNumber ?? 0) - (right.seasonNumber ?? 0),
      ),
      transactions,
    }
  }

  static exportCsv = async (filters: RevenueReportFilters) => {
    const transactions = await this.materialize(filters)
    const headings = [
      'Date',
      'Title',
      'Type',
      'Season',
      'Customer',
      'Email',
      'Provider',
      'Status',
      'Currency',
      'Gross',
      'Tax estimate',
      'Store fee estimate',
      'Distributable',
      'Reeplay',
      'Content owner',
      'Distributor',
      'Transaction ID',
      'Order ID',
      'Environment',
      'Financial scope',
      'Ledger classification',
      'Storefront',
      'Pricing evidence',
      'Historical estimate',
      'Settlement currency',
      'Settled net proceeds',
      'Statement entry type',
      'Statement amount',
    ]
    const rows = transactions.map(transaction => [
      transaction.purchasedAt,
      transaction.title,
      transaction.contentType,
      transaction.seasonNumber ?? '',
      transaction.user?.name ?? '',
      transaction.user?.email ?? '',
      transaction.provider,
      transaction.status,
      transaction.currency,
      transaction.accounting.grossAmount,
      transaction.accounting.taxAmount,
      transaction.accounting.storeFeeAmount,
      transaction.accounting.distributableAmount,
      transaction.accounting.reeplayAmount,
      transaction.accounting.contentOwnerAmount,
      transaction.accounting.distributorAmount,
      transaction.transactionId,
      transaction.storeOrderId ?? '',
      transaction.environment ?? '',
      transaction.isTestTransaction ? 'test' : 'production',
      transaction.classification,
      transaction.storefront ?? '',
      transaction.pricingEvidence,
      transaction.estimated ? 'yes' : 'no',
      transaction.settlement?.currency ?? '',
      transaction.settlement?.netProceedsAmount ?? '',
      '',
      '',
    ])
    const statementRows = (await this.statementLedger(filters)).map(entry => [
      entry.transactionDate,
      entry.description,
      entry.contentScope,
      '',
      '',
      '',
      entry.provider,
      '',
      entry.currency,
      '', '', '', '', '', '', '',
      entry.externalReference,
      '',
      '',
      entry.isTestTransaction ? 'test' : 'production',
      'statement-ledger',
      '',
      'store-confirmed',
      'no',
      entry.currency,
      '',
      entry.entryType,
      entry.amount,
    ])
    return [headings, ...rows, ...statementRows]
      .map(row => row.map(escapeCsv).join(','))
      .join('\n')
  }
}
