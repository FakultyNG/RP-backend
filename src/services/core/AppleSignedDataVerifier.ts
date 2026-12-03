import {
  Environment,
  JWSTransactionDecodedPayload,
  ResponseBodyV2DecodedPayload,
  SignedDataVerifier,
  VerificationException,
  VerificationStatus,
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
const verifiers = new Map<string, SignedDataVerifier>()

const getVerifier = (environment: Environment, enableOnlineChecks = true) => {
  const cacheKey = `${environment}:${enableOnlineChecks ? 'online' : 'offline'}`
  const cached = verifiers.get(cacheKey)
  if (cached) return cached

  const appAppleId = environment === Environment.PRODUCTION ? env.APPLE_APP_ID : undefined
  if (environment === Environment.PRODUCTION && (!appAppleId || appAppleId <= 0)) {
    throw new OperationalError('APPLE_APP_ID is required for Apple production verification', 503)
  }

  const verifier = new SignedDataVerifier(
    rootCertificates,
    enableOnlineChecks,
    environment,
    env.APPLE_BUNDLE_ID,
    appAppleId,
  )
  verifiers.set(cacheKey, verifier)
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
    // Apple's online verifier performs OCSP requests in addition to validating
    // the JWS signature and certificate chain. A temporary OCSP network failure
    // must not strand a completed StoreKit purchase. Only that explicit,
    // retryable status is allowed to fall back to offline chain verification;
    // malformed, forged, expired or mismatched transactions remain rejected.
    if (
      error instanceof VerificationException &&
      error.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE
    ) {
      console.warn(`Apple OCSP check unavailable; using signed-date verification (${environment})`)
      try {
        return await getVerifier(environment, false).verifyAndDecodeTransaction(
          signedTransactionInfo,
        )
      } catch {
        // Preserve the public error below without logging the receipt/JWS.
      }
    }
    const verificationStatus =
      error instanceof VerificationException
        ? VerificationStatus[error.status]
        : 'UNKNOWN_VERIFICATION_ERROR'
    console.warn(`Apple signed transaction rejected (${environment}, ${verificationStatus})`)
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
