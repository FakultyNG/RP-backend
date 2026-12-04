const mockLean = jest.fn()
const mockUpdateOne = jest.fn()

jest.mock('../build/src/env', () => ({
  __esModule: true,
  default: {CONTENT_ACCESS_DAYS: 30},
}))

jest.mock('../build/src/models/storePurchase.model', () => ({
  StorePurchaseModel: {
    find: jest.fn(() => ({
      select: jest.fn(() => ({
        sort: jest.fn(() => ({lean: mockLean})),
      })),
    })),
    collection: {updateOne: mockUpdateOne},
  },
}))

const {
  classifyStorePurchaseLedger,
} = require('../build/src/migrations/classifyStorePurchaseLedger')

describe('store purchase ledger classification', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUpdateOne.mockResolvedValue({acknowledged: true})
  })

  test('uses one cross-store access window while retaining each transaction environment', async () => {
    const firstPurchaseAt = new Date('2026-12-01T10:00:00.000Z')
    mockLean.mockResolvedValue([
      {
        _id: 'apple-test',
        userId: 'user-1',
        videoId: 'video-1',
        seasonId: null,
        provider: 'apple',
        status: 'verified',
        purchasedAt: firstPurchaseAt,
        storeEnvironment: 'Sandbox',
      },
      {
        _id: 'google-test',
        userId: 'user-1',
        videoId: 'video-1',
        seasonId: null,
        provider: 'google',
        status: 'verified',
        purchasedAt: new Date('2026-12-02T10:00:00.000Z'),
        storeEnvironment: 'Test',
      },
      {
        _id: 'apple-production',
        userId: 'user-1',
        videoId: 'video-1',
        seasonId: null,
        provider: 'apple',
        status: 'verified',
        purchasedAt: new Date('2026-12-03T10:00:00.000Z'),
        storeEnvironment: 'Production',
      },
    ])

    await expect(classifyStorePurchaseLedger()).resolves.toEqual({
      scanned: 3,
      production: 1,
      test: 2,
      duplicates: 2,
      updated: 3,
    })

    expect(mockUpdateOne).toHaveBeenNthCalledWith(
      1,
      {_id: 'apple-test'},
      {$set: {isTestTransaction: true, classification: 'sale'}},
    )
    expect(mockUpdateOne).toHaveBeenNthCalledWith(
      2,
      {_id: 'google-test'},
      {$set: {isTestTransaction: true, classification: 'duplicate-active-entitlement'}},
    )
    expect(mockUpdateOne).toHaveBeenNthCalledWith(
      3,
      {_id: 'apple-production'},
      {$set: {isTestTransaction: false, classification: 'duplicate-active-entitlement'}},
    )
  })
})
