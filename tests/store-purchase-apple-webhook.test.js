const mockVerifyAppleSignedNotification = jest.fn()
const mockStorePurchaseFindOne = jest.fn()
const mockStoreNotificationExists = jest.fn()
const mockStoreNotificationCreate = jest.fn()
const mockEntitlementUpdateOne = jest.fn()

jest.mock('../build/src/env', () => ({
  __esModule: true,
  default: {
    CONTENT_ACCESS_DAYS: 30,
    APPLE_MOVIE_PRODUCT_ID: 'app.reeplay.ppv.movie.30d',
    APPLE_SEASON_PRODUCT_ID: 'app.reeplay.ppv.season.30d',
    APPLE_BUNDLE_ID: 'com.reeplayv2',
  },
}))

jest.mock('../build/src/services/core/AppleSignedDataVerifier', () => ({
  verifyAppleSignedNotification: mockVerifyAppleSignedNotification,
  verifyAppleSignedTransaction: jest.fn(),
}))

jest.mock('../build/src/models/storePurchase.model', () => ({
  StorePurchaseModel: { findOne: mockStorePurchaseFindOne },
}))

jest.mock('../build/src/models/storeNotification.model', () => ({
  StoreNotificationModel: {
    exists: mockStoreNotificationExists,
    create: mockStoreNotificationCreate,
  },
}))

jest.mock('../build/src/models/contentEntitlement.model', () => ({
  ContentEntitlementModel: { updateOne: mockEntitlementUpdateOne },
}))

const { StorePurchaseService } = require('../build/src/services/core/StorePurchaseService')

const purchase = () => ({
  userId: 'user-1',
  videoId: 'video-1',
  seasonId: null,
  transactionId: 'transaction-1',
  status: 'verified',
  save: jest.fn().mockResolvedValue(undefined),
})

describe('Apple App Store Server Notifications V2', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockStoreNotificationExists.mockResolvedValue(null)
    mockStoreNotificationCreate.mockResolvedValue({ _id: 'event-1' })
    mockEntitlementUpdateOne.mockResolvedValue({ modifiedCount: 1 })
  })

  test('rejects a forged notification before reading purchase records', async () => {
    mockVerifyAppleSignedNotification.mockRejectedValue(
      new Error('Apple notification signature could not be verified'),
    )

    await expect(StorePurchaseService.reconcileAppleNotification('forged-payload')).rejects.toThrow(
      'Apple notification signature could not be verified',
    )
    expect(mockStorePurchaseFindOne).not.toHaveBeenCalled()
    expect(mockStoreNotificationCreate).not.toHaveBeenCalled()
  })

  test('processes a verified refund and records its notification UUID', async () => {
    const storedPurchase = purchase()
    mockStorePurchaseFindOne.mockResolvedValue(storedPurchase)
    mockVerifyAppleSignedNotification.mockResolvedValue({
      environment: 'Sandbox',
      notification: {
        version: '2.0',
        notificationUUID: 'notification-1',
        notificationType: 'REFUND',
      },
      transaction: { transactionId: 'transaction-1', environment: 'Sandbox' },
    })

    await expect(
      StorePurchaseService.reconcileAppleNotification('signed-payload'),
    ).resolves.toEqual({ ignored: false, revoked: true })
    expect(storedPurchase.status).toBe('revoked')
    expect(storedPurchase.revocationReason).toBe('REFUND')
    expect(storedPurchase.save).toHaveBeenCalledTimes(1)
    expect(mockEntitlementUpdateOne).toHaveBeenCalledTimes(1)
    expect(mockStoreNotificationCreate).toHaveBeenCalledWith({
      provider: 'apple',
      notificationId: 'notification-1',
      notificationType: 'REFUND',
      environment: 'Sandbox',
      transactionId: 'transaction-1',
      outcome: 'revoked',
    })
  })

  test('ignores a replayed notification without repeating the revocation', async () => {
    mockStoreNotificationExists.mockResolvedValue({ _id: 'event-1' })
    mockVerifyAppleSignedNotification.mockResolvedValue({
      environment: 'Production',
      notification: {
        version: '2.0',
        notificationUUID: 'notification-1',
        notificationType: 'REFUND',
      },
      transaction: { transactionId: 'transaction-1', environment: 'Production' },
    })

    await expect(
      StorePurchaseService.reconcileAppleNotification('signed-payload'),
    ).resolves.toEqual({ duplicate: true })
    expect(mockStorePurchaseFindOne).not.toHaveBeenCalled()
    expect(mockEntitlementUpdateOne).not.toHaveBeenCalled()
    expect(mockStoreNotificationCreate).not.toHaveBeenCalled()
  })

  test('accepts and records a signed V2 test notification', async () => {
    mockVerifyAppleSignedNotification.mockResolvedValue({
      environment: 'Sandbox',
      notification: {
        version: '2.0',
        notificationUUID: 'test-notification-1',
        notificationType: 'TEST',
      },
    })

    await expect(
      StorePurchaseService.reconcileAppleNotification('signed-test-payload'),
    ).resolves.toEqual({ ignored: true, revoked: false })
    expect(mockStoreNotificationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        notificationId: 'test-notification-1',
        notificationType: 'TEST',
        outcome: 'ignored',
      }),
    )
  })
})
