import { ProviderStatementTransactionModel } from '../models/providerStatementTransaction.model'
import { StorePurchaseModel } from '../models/storePurchase.model'

const entries = [
  ['2026-12-06', 'store-fee', -0.04],
  ['2026-12-06', 'gross-credit', 0.23],
  ['2026-12-05', 'store-fee', -0.04],
  ['2026-12-05', 'gross-credit', 0.23],
  ['2026-12-04', 'store-fee', -0.67],
  ['2026-12-04', 'gross-credit', 0.1],
  ['2026-12-03', 'store-fee', -0.08],
  ['2026-12-03', 'gross-credit', 0.47],
  ['2026-12-01', 'store-fee', -0.14],
  ['2026-12-01', 'gross-credit', 0.91],
] as const

export const seedGooglePlayMovieTestStatement = async () => {
  const operations = entries.map(([date, entryType, amount]) => ({
    updateOne: {
      filter: { externalReference: `google-play-test-movie-${date}-${entryType}` },
      update: {
        $set: {
          provider: 'google',
          transactionDate: new Date(`${date}T12:00:00.000Z`),
          description: 'Google Play Apps',
          amount,
          currency: 'USD',
          entryType,
          contentScope: 'movie',
          isTestTransaction: true,
          source: 'google-play-statement',
          note: 'Test transaction imported from the December 2026 Google Play statement.',
        },
        $setOnInsert: {
          externalReference: `google-play-test-movie-${date}-${entryType}`,
          importedAt: new Date(),
        },
      },
      upsert: true,
    },
  }))

  // Use the native collection operation here because every discriminator is a
  // literal validated by this migration and Mongoose's generic bulk type
  // widens mapped tuple values to `string` during production compilation.
  const ledgerResult = await ProviderStatementTransactionModel.collection.bulkWrite(operations)

  // The only Google purchase that existed before this statement import is the
  // December 4 test purchase. Use an immutable import cut-off instead of its
  // provider timestamp (which can differ from the statement date), and persist
  // the store environment so later classifier runs retain the test label.
  const existingPurchaseResult = await StorePurchaseModel.updateMany(
    {
      provider: 'google',
      createdAt: { $lt: new Date('2026-12-08T00:00:00.000Z') },
    },
    { $set: { isTestTransaction: true, storeEnvironment: 'test' } },
  )

  return {
    statementEntries: entries.length,
    inserted: ledgerResult.upsertedCount,
    refreshed: ledgerResult.modifiedCount,
    december4PurchasesMarkedTest: existingPurchaseResult.modifiedCount,
  }
}
