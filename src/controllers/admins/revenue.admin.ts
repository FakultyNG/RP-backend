import {
  RevenueAccountingService,
  RevenueSettingsInput,
} from '../../services/core/RevenueAccountingService'
import {
  RevenueReconciliationService,
  RevenueReportFilters,
} from '../../services/core/RevenueReconciliationService'
import { Catch } from '../../utils/Catch'
import { GetDefined } from '../../utils/GetDefined'
import { sendResponse } from '../../utils/responder'
import { reconcileStorePurchasePrices } from '../../migrations/reconcileStorePurchasePrices'
import { classifyStorePurchaseLedger } from '../../migrations/classifyStorePurchaseLedger'
import { isValidObjectId } from 'mongoose'
import { StorePurchaseModel } from '../../models/storePurchase.model'
import { OperationalError } from '../../utils/OperationalError'

const filtersFromQuery = (query: Record<string, unknown>): RevenueReportFilters => ({
  days: Number(query.days ?? 30),
  provider:
    typeof query.provider === 'string'
      ? (query.provider as RevenueReportFilters['provider'])
      : 'all',
  contentType:
    typeof query.contentType === 'string'
      ? (query.contentType as RevenueReportFilters['contentType'])
      : 'all',
  status:
    typeof query.status === 'string' ? (query.status as RevenueReportFilters['status']) : 'all',
  environment:
    typeof query.environment === 'string'
      ? (query.environment as RevenueReportFilters['environment'])
      : 'production',
  classification:
    typeof query.classification === 'string'
      ? (query.classification as RevenueReportFilters['classification'])
      : 'sales',
})

export class AdminRevenueController {
  static overview = Catch.async(async ({ query }, res) => {
    sendResponse({
      res,
      message: 'Revenue reconciliation fetched successfully',
      data: await RevenueReconciliationService.overview(filtersFromQuery(query)),
    })
  })

  static contentDetail = Catch.async(async ({ query, params }, res) => {
    sendResponse({
      res,
      message: 'Content purchase history fetched successfully',
      data: await RevenueReconciliationService.contentDetail(
        params.videoId,
        filtersFromQuery(query),
      ),
    })
  })

  static exportCsv = Catch.async(async ({ query }, res) => {
    const csv = await RevenueReconciliationService.exportCsv(filtersFromQuery(query))
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="reeplay-reconciliation.csv"')
    res.status(200).send(csv)
  })

  static getSettings = Catch.async(async (_, res) => {
    sendResponse({
      res,
      message: 'Revenue settings fetched successfully',
      data: await RevenueAccountingService.getSettings(),
    })
  })

  static updateSettings = Catch.async(async ({ body, user }, res) => {
    const currentUser = GetDefined.loggedInUser(user)
    const input: RevenueSettingsInput = {
      taxPercent: Number(body.taxPercent),
      appleStoreFeePercent: Number(body.appleStoreFeePercent),
      googleStoreFeePercent: Number(body.googleStoreFeePercent),
      reeplayPercent: Number(body.reeplayPercent),
      contentOwnerPercent: Number(body.contentOwnerPercent),
      distributorPercent: Number(body.distributorPercent),
    }
    sendResponse({
      res,
      message: 'Revenue settings updated successfully',
      data: await RevenueAccountingService.updateSettings(input, currentUser.id),
    })
  })

  static reconcilePricing = Catch.async(async (_, res) => {
    const pricing = await reconcileStorePurchasePrices()
    const ledger = await classifyStorePurchaseLedger()
    sendResponse({
      res,
      message: 'Storefront pricing reconciliation completed',
      data: { ...pricing, ledger },
    })
  })

  static updateTransactionTax = Catch.async(async ({ params, body }, res) => {
    if (!isValidObjectId(params.purchaseId)) {
      throw new OperationalError('Invalid purchase identifier', 400)
    }
    const taxAmount = Number(body.taxAmount)
    const purchase = await StorePurchaseModel.findById(params.purchaseId)
    if (!purchase) throw new OperationalError('Purchase transaction was not found', 404)
    const accounting = await RevenueAccountingService.updateTransactionTax({
      purchase,
      taxAmount,
    })
    purchase.accounting = accounting as any
    await purchase.save()
    sendResponse({
      res,
      message: 'Transaction VAT updated successfully',
      data: {
        id: purchase._id,
        currency: purchase.accounting?.currency ?? purchase.currency,
        accounting: purchase.accounting,
      },
    })
  })
}
