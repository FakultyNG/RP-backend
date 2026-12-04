import env from '../env'
import { StorePurchaseModel } from '../models/storePurchase.model'

const isTestEnvironment = (provider: string, environment?: string | null) => {
  if (!environment) return false
  return provider === 'apple' ? /sandbox|test/i.test(environment) : /^test$/i.test(environment)
}

const accessWindowEnd = (purchasedAt: Date) => {
  const end = new Date(purchasedAt)
  end.setUTCDate(end.getUTCDate() + env.CONTENT_ACCESS_DAYS)
  return end
}

export const classifyStorePurchaseLedger = async () => {
  const purchases = await StorePurchaseModel.find({ status: { $in: ['verified', 'revoked'] } })
    .select(
      '_id userId videoId seasonId provider status purchasedAt storeEnvironment isTestTransaction classification',
    )
    .sort({ purchasedAt: 1, _id: 1 })
    .lean()

  const activeWindows = new Map<string, Date>()
  let production = 0
  let test = 0
  let duplicates = 0
  let updated = 0

  for (const purchase of purchases) {
    const isTestTransaction = isTestEnvironment(
      purchase.provider,
      purchase.storeEnvironment,
    )
    if (isTestTransaction) test += 1
    else production += 1

    let classification: 'sale' | 'duplicate-active-entitlement' = 'sale'
    if (purchase.status === 'verified') {
      // Entitlements belong to the Reeplay account, not to one storefront or
      // environment. Test/production remains a financial reporting dimension,
      // while the active-access window spans Apple and Google alike.
      const key = [
        purchase.userId.toString(),
        purchase.videoId.toString(),
        purchase.seasonId?.toString() ?? 'title',
      ].join(':')
      const currentWindowEnd = activeWindows.get(key)
      if (currentWindowEnd && purchase.purchasedAt < currentWindowEnd) {
        classification = 'duplicate-active-entitlement'
        duplicates += 1
      } else {
        activeWindows.set(key, accessWindowEnd(purchase.purchasedAt))
      }
    }

    if (
      purchase.isTestTransaction !== isTestTransaction ||
      purchase.classification !== classification
    ) {
      await StorePurchaseModel.collection.updateOne(
        { _id: purchase._id },
        { $set: { isTestTransaction, classification } },
      )
      updated += 1
    }
  }

  return { scanned: purchases.length, production, test, duplicates, updated }
}
