const mockVerifierInstances = new Map()
const mockSandboxNotification = jest.fn()
const mockSandboxTransaction = jest.fn()
const mockSandboxOfflineTransaction = jest.fn()
const mockProductionNotification = jest.fn()
const mockProductionTransaction = jest.fn()
const mockSignedDataVerifier = jest
  .fn()
  .mockImplementation((roots, onlineChecks, environment, bundleId, appAppleId) => {
    const sandbox = environment === 'Sandbox'
    const instance = {
      roots,
      onlineChecks,
      environment,
      bundleId,
      appAppleId,
      verifyAndDecodeNotification: sandbox ? mockSandboxNotification : mockProductionNotification,
      verifyAndDecodeTransaction: sandbox
        ? onlineChecks
          ? mockSandboxTransaction
          : mockSandboxOfflineTransaction
        : mockProductionTransaction,
    }
    mockVerifierInstances.set(`${environment}:${onlineChecks}`, instance)
    return instance
  })

jest.mock('@apple/app-store-server-library', () => ({
  Environment: {
    SANDBOX: 'Sandbox',
    PRODUCTION: 'Production',
  },
  SignedDataVerifier: mockSignedDataVerifier,
  VerificationException: Error,
  VerificationStatus: {
    RETRYABLE_VERIFICATION_FAILURE: 2,
  },
}))

jest.mock('../build/src/env', () => ({
  __esModule: true,
  default: {
    APPLE_APP_ID: 6838850959,
    APPLE_BUNDLE_ID: 'com.reeplayv2',
  },
}))

const {
  verifyAppleSignedNotification,
  verifyAppleSignedTransaction,
} = require('../build/src/services/core/AppleSignedDataVerifier')

describe('Apple signed-data verification', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('verifies sandbox notification and nested transaction with the same trusted verifier', async () => {
    mockSandboxNotification.mockResolvedValue({
      version: '2.0',
      data: { signedTransactionInfo: 'signed-transaction' },
    })
    mockSandboxTransaction.mockResolvedValue({
      transactionId: 'transaction-1',
      environment: 'Sandbox',
    })
    const promise = verifyAppleSignedNotification('signed-notification')

    await expect(promise).resolves.toEqual({
      environment: 'Sandbox',
      notification: {
        version: '2.0',
        data: { signedTransactionInfo: 'signed-transaction' },
      },
      transaction: { transactionId: 'transaction-1', environment: 'Sandbox' },
    })
    expect(mockSignedDataVerifier).toHaveBeenCalledWith(
      expect.arrayContaining([expect.any(Buffer)]),
      true,
      'Sandbox',
      'com.reeplayv2',
      undefined,
    )
  })

  test('requires the numeric app ID when verifying a production transaction', async () => {
    mockProductionTransaction.mockResolvedValue({
      transactionId: 'transaction-2',
      environment: 'Production',
    })
    const promise = verifyAppleSignedTransaction('signed-transaction', 'Production')

    await expect(promise).resolves.toEqual({
      transactionId: 'transaction-2',
      environment: 'Production',
    })
    expect(mockSignedDataVerifier).toHaveBeenCalledWith(
      expect.arrayContaining([expect.any(Buffer)]),
      true,
      'Production',
      'com.reeplayv2',
      6838850959,
    )
  })

  test('falls back to signed-date chain verification only for a retryable OCSP failure', async () => {
    mockSandboxTransaction.mockRejectedValueOnce(
      Object.assign(new Error('OCSP temporarily unavailable'), { status: 2 }),
    )
    mockSandboxOfflineTransaction.mockResolvedValueOnce({
      transactionId: 'transaction-offline-verified',
      environment: 'Sandbox',
    })

    await expect(
      verifyAppleSignedTransaction('signed-transaction', 'Sandbox'),
    ).resolves.toEqual({
      transactionId: 'transaction-offline-verified',
      environment: 'Sandbox',
    })
    expect(mockSignedDataVerifier).toHaveBeenCalledWith(
      expect.arrayContaining([expect.any(Buffer)]),
      false,
      'Sandbox',
      'com.reeplayv2',
      undefined,
    )
  })

  test('rejects a notification that fails both trusted environment verifiers', async () => {
    mockSandboxNotification.mockRejectedValue(new Error('bad signature'))
    mockProductionNotification.mockRejectedValue(new Error('bad signature'))
    const promise = verifyAppleSignedNotification('forged-notification')

    await expect(promise).rejects.toThrow('Apple notification signature could not be verified')
  })
})
