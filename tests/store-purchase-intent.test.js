const crypto = require('node:crypto')

const mockIntentCreate = jest.fn()
const mockIntentFindById = jest.fn()
const mockIntentFindOne = jest.fn()
const mockPurchaseFindOne = jest.fn()
const mockPurchaseCreate = jest.fn()
const mockPurchaseDeleteOne = jest.fn()
const mockEntitlementFindOne = jest.fn()
const mockEntitlementFindOneAndUpdate = jest.fn()
const mockVideoFindById = jest.fn()
const mockGetAccessToken = jest.fn()
const mockVerifyAppleSignedTransaction = jest.fn()
const mockRevenueCalculate = jest.fn()

const mockEnv = {
  CONTENT_ACCESS_DAYS: 30,
  APPLE_MOVIE_PRODUCT_ID: 'reeplay_movie_apple',
  APPLE_SEASON_PRODUCT_ID: 'reeplay_season_apple',
  GOOGLE_MOVIE_PRODUCT_ID: 'reeplay_movie_google',
  GOOGLE_SEASON_PRODUCT_ID: 'reeplay_season_google',
  GOOGLE_PLAY_PACKAGE_NAME: 'com.reeplayv2',
  GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64: Buffer.from(
    JSON.stringify({ client_email: 'billing@example.test' }),
  ).toString('base64'),
}

jest.mock('../build/src/env', () => ({
  __esModule: true,
  default: mockEnv,
}))

jest.mock('../build/src/models/storePurchaseIntent.model', () => ({
  StorePurchaseIntentModel: {
    create: mockIntentCreate,
    findById: mockIntentFindById,
    findOne: mockIntentFindOne,
  },
}))

jest.mock('../build/src/models/storePurchase.model', () => ({
  StorePurchaseModel: {
    findOne: mockPurchaseFindOne,
    create: mockPurchaseCreate,
    deleteOne: mockPurchaseDeleteOne,
  },
}))

jest.mock('../build/src/models/contentEntitlement.model', () => ({
  ContentEntitlementModel: {
    findOne: mockEntitlementFindOne,
    findOneAndUpdate: mockEntitlementFindOneAndUpdate,
  },
}))

jest.mock('../build/src/models/videos.model', () => ({
  VideoModel: { findById: mockVideoFindById },
}))

jest.mock('../build/src/models/seasons.model', () => ({
  SeasonModel: { findOne: jest.fn() },
}))

jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({ getAccessToken: mockGetAccessToken })),
  OAuth2Client: jest.fn(),
}))

jest.mock('../build/src/services/core/AppleSignedDataVerifier', () => ({
  verifyAppleSignedNotification: jest.fn(),
  verifyAppleSignedTransaction: mockVerifyAppleSignedTransaction,
}))

jest.mock('../build/src/services/core/RevenueAccountingService', () => ({
  RevenueAccountingService: { calculate: mockRevenueCalculate },
}))

const { StorePurchaseService } = require('../build/src/services/core/StorePurchaseService')

const currentUser = { _id: 'user-1', role: 'customer' }
const video = {
  _id: { toString: () => 'video-1' },
  active: true,
  vidClass: 'premium',
  type: 'movie',
  title: 'Test movie',
}

const mockVideo = () => {
  mockVideoFindById.mockReturnValue({
    select: jest.fn().mockResolvedValue(video),
  })
}

describe('content-bound store purchase intents', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockEntitlementFindOne.mockResolvedValue(null)
    mockVideo()
    mockGetAccessToken.mockResolvedValue('publisher-token')
    mockRevenueCalculate.mockResolvedValue({
      source: 'purchase',
      pricingSource: 'reference',
      grossAmount: 0.59,
      taxAmount: 0,
      storeFeeAmount: 0.09,
      distributableAmount: 0.5,
      reeplayAmount: 0.5,
      contentOwnerAmount: 0,
      distributorAmount: 0,
    })
    global.fetch = jest.fn()
  })

  afterAll(() => {
    delete global.fetch
  })

  test('creates an expiring intent for the selected premium title', async () => {
    mockIntentCreate.mockImplementation(async input => ({
      ...input,
      _id: { toString: () => 'intent-1' },
    }))

    const result = await StorePurchaseService.createPurchaseIntent({
      currentUser,
      provider: 'google',
      videoId: 'video-1',
    })

    expect(mockIntentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        videoId: video._id,
        seasonId: null,
        target: 'movie',
        productId: 'reeplay_movie_google',
      }),
    )
    expect(result).toEqual(
      expect.objectContaining({
        intentId: expect.any(Object),
        target: 'movie',
        productId: 'reeplay_movie_google',
      }),
    )
  })

  test('does not open another store order while content access is active', async () => {
    mockEntitlementFindOne.mockResolvedValue({
      _id: 'active-entitlement-1',
      status: 'active',
      accessEndsAt: new Date(Date.now() + 60_000),
    })

    await expect(
      StorePurchaseService.createPurchaseIntent({
        currentUser,
        provider: 'google',
        videoId: 'video-1',
      }),
    ).rejects.toThrow('Content access is already active')

    expect(mockIntentCreate).not.toHaveBeenCalled()
  })

  test('creates a title-specific Apple account token for StoreKit recovery', async () => {
    mockIntentCreate.mockImplementation(async input => ({
      ...input,
      _id: { toString: () => 'intent-apple-1' },
    }))

    const result = await StorePurchaseService.createPurchaseIntent({
      currentUser,
      provider: 'apple',
      videoId: 'video-1',
    })

    expect(result).toEqual(
      expect.objectContaining({
        provider: 'apple',
        productId: 'reeplay_movie_apple',
        accountToken: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        ),
      }),
    )
    expect(mockIntentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'apple',
        productId: 'reeplay_movie_apple',
        accountToken: result.accountToken,
      }),
    )
  })

  test('verifies the StoreKit JWS directly and restores its exact title', async () => {
    const accountToken = crypto.randomUUID()
    const entitlement = {_id: 'entitlement-apple-1'}
    mockIntentFindById.mockResolvedValue({
      _id: {toString: () => 'intent-apple-1'},
      userId: {toString: () => 'user-1'},
      videoId: {toString: () => 'video-1'},
      seasonId: null,
      provider: 'apple',
      target: 'movie',
      productId: 'reeplay_movie_apple',
      accountToken,
      status: 'verified',
      expiresAt: new Date(Date.now() + 60_000),
    })
    mockVerifyAppleSignedTransaction.mockResolvedValue({
      transactionId: 'apple-transaction-1',
      productId: 'reeplay_movie_apple',
      appAccountToken: accountToken,
      purchaseDate: Date.now(),
      environment: 'Sandbox',
    })
    mockPurchaseFindOne.mockResolvedValue({
      userId: {toString: () => 'user-1'},
      videoId: {toString: () => 'video-1'},
      seasonId: null,
    })
    mockEntitlementFindOne.mockResolvedValue(entitlement)

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'apple',
        intentId: 'intent-apple-1',
        productId: 'reeplay_movie_apple',
        transactionId: 'apple-transaction-1',
        purchaseToken: 'signed-storekit-jws',
      }),
    ).resolves.toEqual({entitlement, duplicate: true})

    expect(mockVerifyAppleSignedTransaction).toHaveBeenCalledWith(
      'signed-storekit-jws',
      expect.anything(),
    )
  })

  test('does not mask an Apple order-token mismatch as a signature failure', async () => {
    const accountToken = crypto.randomUUID()
    mockIntentFindById.mockResolvedValue({
      _id: {toString: () => 'intent-apple-1'},
      userId: {toString: () => 'user-1'},
      videoId: {toString: () => 'video-1'},
      seasonId: null,
      provider: 'apple',
      target: 'movie',
      productId: 'reeplay_movie_apple',
      accountToken,
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
    })
    mockVerifyAppleSignedTransaction.mockResolvedValue({
      transactionId: 'apple-transaction-1',
      productId: 'reeplay_movie_apple',
      appAccountToken: crypto.randomUUID(),
      purchaseDate: Date.now(),
      environment: 'Sandbox',
    })

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'apple',
        intentId: 'intent-apple-1',
        productId: 'reeplay_movie_apple',
        transactionId: 'apple-transaction-1',
        purchaseToken: 'signed-storekit-jws',
      }),
    ).rejects.toThrow('Apple purchase belongs to a different Reeplay order')
  })

  test('records a cross-store purchase as a duplicate without extending active access', async () => {
    const accountToken = crypto.randomUUID()
    const saveIntent = jest.fn()
    const activeEntitlement = {
      _id: 'entitlement-active-1',
      accessEndsAt: new Date(Date.now() + 60_000),
    }
    const savePurchase = jest.fn()
    mockIntentFindById.mockResolvedValue({
      _id: {toString: () => 'intent-apple-duplicate'},
      userId: {toString: () => 'user-1'},
      videoId: {toString: () => 'video-1'},
      seasonId: null,
      provider: 'apple',
      target: 'movie',
      productId: 'reeplay_movie_apple',
      accountToken,
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
      save: saveIntent,
    })
    mockVerifyAppleSignedTransaction.mockResolvedValue({
      transactionId: 'apple-transaction-duplicate',
      productId: 'reeplay_movie_apple',
      appAccountToken: accountToken,
      purchaseDate: Date.now(),
      environment: 'Sandbox',
    })
    mockPurchaseFindOne.mockResolvedValue(null)
    mockEntitlementFindOne.mockResolvedValue(activeEntitlement)
    mockPurchaseCreate.mockResolvedValue({status: 'processing', save: savePurchase})

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'apple',
        intentId: 'intent-apple-duplicate',
        productId: 'reeplay_movie_apple',
        transactionId: 'apple-transaction-duplicate',
        purchaseToken: 'signed-storekit-jws',
      }),
    ).resolves.toEqual({
      entitlement: activeEntitlement,
      duplicate: true,
      duplicateActiveEntitlement: true,
    })

    expect(mockPurchaseCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        classification: 'duplicate-active-entitlement',
        isTestTransaction: true,
      }),
    )
    expect(mockEntitlementFindOneAndUpdate).not.toHaveBeenCalled()
    expect(savePurchase).toHaveBeenCalled()
    expect(saveIntent).toHaveBeenCalled()
  })

  test('recovers an Apple purchase intent from its signed account-token hint after restart', async () => {
    const accountToken = crypto.randomUUID()
    const signedTransaction = `header.${Buffer.from(
      JSON.stringify({appAccountToken: accountToken}),
    ).toString('base64url')}.signature`
    const entitlement = {_id: 'entitlement-apple-1'}
    mockIntentFindOne.mockResolvedValue({
      _id: {toString: () => 'intent-apple-1'},
      userId: {toString: () => 'user-1'},
      videoId: {toString: () => 'video-1'},
      seasonId: null,
      provider: 'apple',
      target: 'movie',
      productId: 'reeplay_movie_apple',
      accountToken,
      status: 'verified',
      expiresAt: new Date(Date.now() + 60_000),
    })
    mockVerifyAppleSignedTransaction.mockResolvedValue({
      transactionId: 'apple-transaction-1',
      productId: 'reeplay_movie_apple',
      appAccountToken: accountToken,
      purchaseDate: Date.now(),
      environment: 'Sandbox',
    })
    mockPurchaseFindOne.mockResolvedValue({
      userId: {toString: () => 'user-1'},
      videoId: {toString: () => 'video-1'},
      seasonId: null,
    })
    mockEntitlementFindOne.mockResolvedValue(entitlement)

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'apple',
        productId: 'reeplay_movie_apple',
        transactionId: 'apple-transaction-1',
        purchaseToken: signedTransaction,
        videoId: 'another-selected-video',
      }),
    ).resolves.toEqual({entitlement, duplicate: true})

    expect(mockIntentFindOne).toHaveBeenCalledWith({
      userId: 'user-1',
      provider: 'apple',
      accountToken,
    })
    expect(mockVerifyAppleSignedTransaction).toHaveBeenCalledWith(
      signedTransaction,
      expect.anything(),
    )
  })

  test('rejects a receipt whose Google profile does not match the purchase intent', async () => {
    mockIntentFindById.mockResolvedValue({
      _id: { toString: () => 'intent-1' },
      userId: { toString: () => 'user-1' },
      videoId: { toString: () => 'video-1' },
      seasonId: null,
      provider: 'google',
      target: 'movie',
      productId: 'reeplay_movie_google',
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
    })
    global.fetch.mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        purchaseState: 0,
        orderId: 'order-1',
        purchaseTimeMillis: String(Date.now()),
        obfuscatedExternalAccountId: crypto.createHash('sha256').update('user-1').digest('hex'),
        obfuscatedExternalProfileId: 'different-intent',
      }),
    })

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'google',
        intentId: 'intent-1',
        productId: 'reeplay_movie_google',
        purchaseToken: 'purchase-token-1',
      }),
    ).rejects.toThrow('Google Play purchase belongs to a different content order')

    expect(mockPurchaseFindOne).not.toHaveBeenCalled()
  })

  test('recovers the newest pending Google order when an older client omits its target', async () => {
    const saveIntent = jest.fn()
    const recoveredIntent = {
      _id: {toString: () => 'intent-1'},
      userId: {toString: () => 'user-1'},
      videoId: {toString: () => 'video-1'},
      seasonId: null,
      provider: 'google',
      target: 'movie',
      productId: 'reeplay_movie_google',
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
      save: saveIntent,
    }
    const sort = jest.fn().mockResolvedValue(recoveredIntent)
    mockIntentFindOne.mockReturnValue({sort})
    mockPurchaseFindOne.mockResolvedValue(null)
    const savePurchase = jest.fn()
    mockPurchaseCreate.mockResolvedValue({status: 'processing', save: savePurchase})
    mockEntitlementFindOne.mockResolvedValue(null)
    const entitlement = {_id: 'entitlement-1'}
    mockEntitlementFindOneAndUpdate.mockResolvedValue(entitlement)
    global.fetch.mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        purchaseState: 0,
        orderId: 'order-1',
        purchaseTimeMillis: String(Date.now()),
        obfuscatedExternalAccountId: crypto.createHash('sha256').update('user-1').digest('hex'),
      }),
    })

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'google',
        recovery: true,
        legacyPurchase: true,
        productId: 'reeplay_movie_google',
        purchaseToken: 'legacy-unconsumed-token',
      }),
    ).resolves.toEqual({entitlement, duplicate: false})

    expect(sort).toHaveBeenCalledWith({createdAt: -1})
    expect(mockPurchaseCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        purchaseIntentId: recoveredIntent._id,
        videoId: 'video-1',
        productId: 'reeplay_movie_google',
        contentTitle: 'Test movie',
        contentType: 'movie',
        target: 'movie',
        accounting: expect.objectContaining({grossAmount: 0.59}),
      }),
    )
    expect(saveIntent).toHaveBeenCalled()
    expect(savePurchase).toHaveBeenCalled()
  })

  test('never reuses an existing store transaction for another title', async () => {
    mockIntentFindById.mockResolvedValue({
      _id: { toString: () => 'intent-1' },
      userId: { toString: () => 'user-1' },
      videoId: { toString: () => 'video-1' },
      seasonId: null,
      provider: 'google',
      target: 'movie',
      productId: 'reeplay_movie_google',
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
    })
    global.fetch.mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        purchaseState: 0,
        orderId: 'order-1',
        purchaseTimeMillis: String(Date.now()),
        obfuscatedExternalAccountId: crypto.createHash('sha256').update('user-1').digest('hex'),
        obfuscatedExternalProfileId: 'intent-1',
      }),
    })
    mockPurchaseFindOne.mockResolvedValue({
      userId: { toString: () => 'user-1' },
      videoId: { toString: () => 'another-video' },
      seasonId: null,
    })

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'google',
        intentId: 'intent-1',
        productId: 'reeplay_movie_google',
        purchaseToken: 'purchase-token-1',
      }),
    ).rejects.toThrow('This store transaction is already linked to another title')
  })

  test('recovers an already-verified token after its content intent has expired', async () => {
    const entitlement = { _id: 'entitlement-1', accessEndsAt: new Date(Date.now() + 60_000) }
    mockPurchaseFindOne.mockResolvedValue({
      userId: { toString: () => 'user-1' },
      videoId: { toString: () => 'video-1' },
      seasonId: null,
      productId: 'reeplay_movie_google',
      status: 'verified',
    })
    mockEntitlementFindOne.mockResolvedValue(entitlement)
    global.fetch.mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        purchaseState: 0,
        orderId: 'order-1',
        purchaseTimeMillis: String(Date.now()),
        obfuscatedExternalAccountId: crypto.createHash('sha256').update('user-1').digest('hex'),
        obfuscatedExternalProfileId: 'expired-intent',
      }),
    })

    await expect(
      StorePurchaseService.verifyAndGrant({
        currentUser,
        provider: 'google',
        intentId: 'expired-intent',
        recovery: true,
        productId: 'reeplay_movie_google',
        purchaseToken: 'purchase-token-1',
      }),
    ).resolves.toEqual({
      entitlement,
      duplicate: true,
      recovered: true,
    })

    expect(mockIntentFindById).not.toHaveBeenCalled()
    expect(mockEntitlementFindOne).toHaveBeenCalledWith({
      userId: 'user-1',
      videoId: expect.any(Object),
      seasonId: null,
    })
  })
})
