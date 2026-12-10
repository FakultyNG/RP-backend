import mongoose from 'mongoose'
import env from '../env'
import { StorePurchaseModel } from '../models/storePurchase.model'
import {
  GOOGLE_NAIRA_MOVIE_REVENUE,
  RevenueAccountingService,
} from '../services/core/RevenueAccountingService'

// Revenue reporting was intentionally restarted at zero on December 8, 2026.
// The immutable cutoff keeps this startup migration safe: later purchases are
// never excluded when the service restarts or redeploys.
const REVENUE_RESET_CUTOFF = new Date('2026-12-08T14:19:23.334Z')

export const normalizeGoogleMovieRevenue = async () => {
  // Remove the superseded hand-entered statement ledger. Revenue is now
  // derived once per verified Google Play purchase instead of from duplicate
  // statement rows.
  const removedStatementEntries = await mongoose.connection
    .collection('provider_statement_transactions')
    .deleteMany({ source: 'google-play-statement', isTestTransaction: true })

  const resetRevenue = await StorePurchaseModel.collection.updateMany(
    {
      createdAt: { $lt: REVENUE_RESET_CUTOFF },
      excludeFromRevenue: { $ne: true },
    },
    { $set: { excludeFromRevenue: true } },
  )

  const purchases = await StorePurchaseModel.find({
    provider: 'google',
    price: GOOGLE_NAIRA_MOVIE_REVENUE.customerPrice,
    currency: GOOGLE_NAIRA_MOVIE_REVENUE.customerCurrency,
    // Keep the one-time legacy repair from rewriting new source-currency
    // transactions after the reconciliation reset.
    createdAt: { $lt: REVENUE_RESET_CUTOFF },
    $or: [{ target: 'movie' }, { productId: env.GOOGLE_MOVIE_PRODUCT_ID }],
  }).select('_id')

  const accounting = await RevenueAccountingService.calculate({
    grossAmount: GOOGLE_NAIRA_MOVIE_REVENUE.accountingGrossUsd,
    provider: 'google',
    pricingSource: 'regional-catalog',
    currency: 'USD',
    storeFeeAmountOverride: GOOGLE_NAIRA_MOVIE_REVENUE.accountingFeeUsd,
  })

  const normalizedPurchases = await StorePurchaseModel.collection.updateMany(
    { _id: { $in: purchases.map(purchase => purchase._id) } },
    { $set: { accounting } },
  )

  return {
    revenueRecordsReset: resetRevenue.modifiedCount,
    matchedPurchases: purchases.length,
    normalizedPurchases: normalizedPurchases.modifiedCount,
    removedStatementEntries: removedStatementEntries.deletedCount,
  }
}
