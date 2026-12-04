const mockSelect = jest.fn()
const mockUpdateOne = jest.fn()
const mockApplePrice = jest.fn()
const mockGooglePrice = jest.fn()
const mockCalculate = jest.fn()

jest.mock('../build/src/models/storePurchase.model', () => ({
  StorePurchaseModel: {
    find: jest.fn(() => ({ select: mockSelect })),
    collection: { updateOne: mockUpdateOne },
  },
}))

jest.mock('../build/src/services/core/AppleTransactionPricingService', () => ({
  AppleTransactionPricingService: { getTransactionPrice: mockApplePrice },
}))

jest.mock('../build/src/services/core/GooglePlayCatalogPricingService', () => ({
  GooglePlayCatalogPricingService: { getRegionalPrice: mockGooglePrice },
}))

jest.mock('../build/src/services/core/RevenueAccountingService', () => ({
  RevenueAccountingService: { calculate: mockCalculate },
}))

const {
  reconcileStorePurchasePrices,
} = require('../build/src/migrations/reconcileStorePurchasePrices')

describe('historical storefront price reconciliation', () => {
  beforeEach(() => jest.clearAllMocks())

  test('does not promote an Apple fallback price without signed store evidence', async () => {
    mockSelect.mockResolvedValue([
      {
        _id: 'purchase-1',
        provider: 'apple',
        transactionId: 'apple-transaction-1',
        productId: 'app.reeplay.ppv.movie.30d',
        storeEnvironment: 'Sandbox',
        storefront: 'NGA',
        price: 0.59,
        currency: 'USD',
        accounting: { pricingSource: 'reference' },
      },
    ])
    mockApplePrice.mockResolvedValue(null)

    await expect(reconcileStorePurchasePrices()).resolves.toEqual({
      scanned: 1,
      confirmed: 0,
      regionalEstimates: 0,
      unresolved: 1,
    })
    expect(mockApplePrice).toHaveBeenCalledWith({
      transactionId: 'apple-transaction-1',
      preferredEnvironment: 'Sandbox',
    })
    expect(mockUpdateOne).not.toHaveBeenCalled()
  })

  test('records a Google regional catalogue amount as an estimate', async () => {
    mockSelect.mockResolvedValue([
      {
        _id: 'purchase-2',
        provider: 'google',
        transactionId: 'google-transaction-1',
        productId: 'reeplay_movie_google',
        storefront: 'NG',
        accounting: { pricingSource: 'reference' },
      },
    ])
    mockGooglePrice.mockResolvedValue({ amount: 359, currency: 'NGN', regionCode: 'NG' })
    mockCalculate.mockResolvedValue({
      source: 'historical-estimate',
      pricingSource: 'regional-catalog',
      grossAmount: 359,
    })

    await expect(reconcileStorePurchasePrices()).resolves.toEqual({
      scanned: 1,
      confirmed: 0,
      regionalEstimates: 1,
      unresolved: 0,
    })
    expect(mockUpdateOne).toHaveBeenCalledWith(
      { _id: 'purchase-2' },
      expect.objectContaining({
        $set: expect.objectContaining({
          price: 359,
          currency: 'NGN',
          storefront: 'NG',
          accounting: expect.objectContaining({ pricingSource: 'regional-catalog' }),
        }),
      }),
    )
  })
})
