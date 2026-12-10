import { StorePurchaseModel } from '../models/storePurchase.model'
import { AppleTransactionPricingService } from '../services/core/AppleTransactionPricingService'
import { GooglePlayCatalogPricingService } from '../services/core/GooglePlayCatalogPricingService'
import { RevenueAccountingService } from '../services/core/RevenueAccountingService'

export const reconcileStorePurchasePrices = async () => {
  const purchases = await StorePurchaseModel.find({
    status: { $in: ['verified', 'revoked'] },
    $or: [
      { 'accounting.grossAmount': { $exists: false } },
      { 'accounting.pricingSource': { $exists: false } },
      { 'accounting.pricingSource': 'reference' },
    ],
  }).select(
    '_id provider productId transactionId storeEnvironment storefront price currency accounting',
  )

  let confirmed = 0
  let regionalEstimates = 0
  let unresolved = 0

  for (const purchase of purchases) {
    let pricing:
      | { amount: number; currency: string; storefront?: string; source: 'store' }
      | { amount: number; currency: string; storefront?: string; source: 'regional-catalog' }
      | null = null

    if (purchase.provider === 'apple') {
      // A legacy row's price field may contain Reeplay's USD fallback. Only
      // Apple's signed transaction can promote unresolved pricing to confirmed.
      const applePrice = await AppleTransactionPricingService.getTransactionPrice({
        transactionId: purchase.transactionId,
        preferredEnvironment: purchase.storeEnvironment ?? undefined,
      })
      if (applePrice) pricing = { ...applePrice, source: 'store' }
    } else {
      const googlePrice = await GooglePlayCatalogPricingService.getRegionalPrice({
        productId: purchase.productId,
        regionCode: purchase.storefront ?? undefined,
      })
      if (googlePrice) {
        pricing = {
          amount: googlePrice.amount,
          currency: googlePrice.currency,
          storefront: googlePrice.regionCode,
          source: 'regional-catalog',
        }
      }
    }

    if (!pricing) {
      unresolved += 1
      continue
    }

    const accounting = await RevenueAccountingService.calculate({
      grossAmount: pricing.amount,
      provider: purchase.provider,
      source: 'historical-estimate',
      pricingSource: pricing.source,
      currency: pricing.currency,
      storefront: pricing.storefront,
    })

    // This migration is the only deliberate exception to snapshot immutability:
    // it upgrades records that never had reliable local pricing evidence.
    await StorePurchaseModel.collection.updateOne(
      { _id: purchase._id },
      {
        $set: {
          price: pricing.amount,
          currency: pricing.currency.toUpperCase(),
          storefront: pricing.storefront ?? purchase.storefront,
          accounting,
        },
      },
    )
    if (pricing.source === 'store') confirmed += 1
    else regionalEstimates += 1
  }

  return { scanned: purchases.length, confirmed, regionalEstimates, unresolved }
}
