import {
  Environment,
  JWSTransactionDecodedPayload,
  ResponseBodyV2DecodedPayload,
  SignedDataVerifier,
} from '@apple/app-store-server-library'
import { APPLE_ROOT_CERTIFICATES_BASE64 } from '../../config/appleRootCertificates'
import env from '../../env'
import { OperationalError } from '../../utils/OperationalError'

type VerifiedAppleNotification = {
  environment: Environment
  notification: ResponseBodyV2DecodedPayload
  transaction?: JWSTransactionDecodedPayload
}

const rootCertificates = APPLE_ROOT_CERTIFICATES_BASE64.map(value => Buffer.from(value, 'base64'))
const verifiers = new Map<Environment, SignedDataVerifier>()

const getVerifier = (environment: Environment) => {
  const cached = verifiers.get(environment)
  if (cached) return cached

  const appAppleId = environment === Environment.PRODUCTION ? env.APPLE_APP_ID : undefined
  if (environment === Environment.PRODUCTION && (!appAppleId || appAppleId <= 0)) {
    throw new OperationalError('APPLE_APP_ID is required for Apple production verification', 503)
  }

  const verifier = new SignedDataVerifier(
    rootCertificates,
    true,
    environment,
    env.APPLE_BUNDLE_ID,
    appAppleId,
  )
  verifiers.set(environment, verifier)
  return verifier
}

export const verifyAppleSignedTransaction = async (
  signedTransactionInfo: string,
  environment: Environment,
) => {
  try {
    return await getVerifier(environment).verifyAndDecodeTransaction(signedTransactionInfo)
  } catch (error) {
    if (error instanceof OperationalError) throw error
    throw new OperationalError('Apple transaction signature could not be verified', 400)
  }
}

export const verifyAppleSignedNotification = async (
  signedPayload: string,
): Promise<VerifiedAppleNotification> => {
  let configurationError: OperationalError | undefined

  // Trying both trusted verifiers is safe: each one independently validates
  // the certificate chain, bundle ID and its expected environment.
  for (const environment of [Environment.SANDBOX, Environment.PRODUCTION]) {
    try {
      const verifier = getVerifier(environment)
      const notification = await verifier.verifyAndDecodeNotification(signedPayload)
      const signedTransactionInfo = notification.data?.signedTransactionInfo
      const transaction = signedTransactionInfo
        ? await verifier.verifyAndDecodeTransaction(signedTransactionInfo)
        : undefined
      return { environment, notification, transaction }
    } catch (error) {
      if (error instanceof OperationalError && error.statusCode === 503) {
        configurationError = error
      }
    }
  }

  if (configurationError) throw configurationError
  throw new OperationalError('Apple notification signature could not be verified', 400)
}
