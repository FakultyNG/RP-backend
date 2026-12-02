const crypto = require('node:crypto')

const mockIntentCreate = jest.fn()
const mockIntentFindById = jest.fn()
const mockPurchaseFindOne = jest.fn()
const mockEntitlementFindOne = jest.fn()
const mockVideoFindById = jest.fn()
const mockGetAccessToken = jest.fn()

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
  },
}))

jest.mock('../build/src/models/storePurchase.model', () => ({
  StorePurchaseModel: {
    findOne: mockPurchaseFindOne,
  },
}))

jest.mock('../build/src/models/contentEntitlement.model', () => ({
  ContentEntitlementModel: { findOne: mockEntitlementFindOne },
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

const { StorePurchaseService } = require('../build/src/services/core/StorePurchaseService')

const currentUser = { _id: 'user-1', role: 'customer' }
const video = {
  _id: { toString: () => 'video-1' },
  active: true,
  vidClass: 'premium',
  type: 'movie',
}

const mockVideo = () => {
  mockVideoFindById.mockReturnValue({
    select: jest.fn().mockResolvedValue(video),
  })
}

describe('Google Play content-bound purchase intents', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockVideo()
    mockGetAccessToken.mockResolvedValue('publisher-token')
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
