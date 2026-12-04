import { AppStoreServerAPIClient, Environment } from '@apple/app-store-server-library'
import env from '../../env'
import { verifyAppleSignedTransaction } from './AppleSignedDataVerifier'

export class AppleTransactionPricingService {
  private static client(environment: Environment) {
    if (!env.APPLE_IAP_ISSUER_ID || !env.APPLE_IAP_KEY_ID || !env.APPLE_IAP_PRIVATE_KEY_BASE64) {
      return null
    }
    const privateKey = Buffer.from(env.APPLE_IAP_PRIVATE_KEY_BASE64, 'base64').toString('utf8')
    return new AppStoreServerAPIClient(
      privateKey,
      env.APPLE_IAP_KEY_ID,
      env.APPLE_IAP_ISSUER_ID,
      env.APPLE_BUNDLE_ID,
      environment,
    )
  }

  static getTransactionPrice = async ({
    transactionId,
    preferredEnvironment,
  }: {
    transactionId: string
    preferredEnvironment?: string
  }) => {
    const prefersSandbox = /sandbox|test/i.test(preferredEnvironment ?? '')
    const environments = prefersSandbox
      ? [Environment.SANDBOX, Environment.PRODUCTION]
      : [Environment.PRODUCTION, Environment.SANDBOX]

    for (const environment of environments) {
      try {
        const client = this.client(environment)
        if (!client) return null
        const response = await client.getTransactionInfo(transactionId)
        if (!response.signedTransactionInfo) continue
        const payload = await verifyAppleSignedTransaction(
          response.signedTransactionInfo,
          environment,
        )
        if (typeof payload.price !== 'number' || !payload.currency) continue
        return {
          amount: payload.price / 1000,
          currency: payload.currency,
          storefront: payload.storefront,
        }
      } catch {
        continue
      }
    }
    return null
  }
}
