import crypto from 'node:crypto'
import { GoogleAuth, OAuth2Client } from 'google-auth-library'
import { AppStoreServerAPIClient, Environment } from '@apple/app-store-server-library'
import env from '../../env'
import { ContentEntitlementModel } from '../../models/contentEntitlement.model'
import { SeasonModel } from '../../models/seasons.model'
import { StoreNotificationModel } from '../../models/storeNotification.model'
import { StorePurchaseIntentModel } from '../../models/storePurchaseIntent.model'
import { StorePurchaseModel } from '../../models/storePurchase.model'
import { VideoModel } from '../../models/videos.model'
import { LoggedInUser, StringOrObjectId } from '../../types'
import { denyGuestUser } from '../../utils/denyGuestUser'
import { OperationalError } from '../../utils/OperationalError'
import { RevenueAccountingService } from './RevenueAccountingService'
import { GooglePlayCatalogPricingService } from './GooglePlayCatalogPricingService'
import {
  verifyAppleSignedNotification,
  verifyAppleSignedTransaction,
} from './AppleSignedDataVerifier'

type StoreProvider = 'apple' | 'google'
type PurchaseTarget = 'movie' | 'season'

interface StorePurchaseInput {
  currentUser: LoggedInUser
  provider: StoreProvider
  intentId?: string
  legacyPurchase?: boolean
  recovery?: boolean
  productId: string
  transactionId?: string
  purchaseToken?: string
  videoId?: string
  seasonId?: string
  expectedAppleAccountToken?: string
}

type VerifiedStoreTransaction = {
  transactionId: string
  productId: string
  purchasedAt: Date
  environment?: string
  orderId?: string
  storefront?: string
  price?: number
  currency?: string
  pricingSource?: 'store' | 'regional-catalog' | 'reference'
  raw: Record<string, unknown>
}

const addAccessDays = (date: Date) => {
  const next = new Date(date)
  next.setUTCDate(next.getUTCDate() + env.CONTENT_ACCESS_DAYS)
  return next
}

const PURCHASE_INTENT_LIFETIME_MS = 3 * 24 * 60 * 60 * 1000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const accountHash = (userId: StringOrObjectId) =>
  crypto.createHash('sha256').update(userId.toString()).digest('hex')

const isTestStoreTransaction = (provider: StoreProvider, environment?: string) => {
  if (!environment) return false
  return provider === 'apple'
    ? /sandbox|test/i.test(environment)
    : /^test$/i.test(environment)
}

const appleAccountToken = (userId: StringOrObjectId) => {
  const hex = accountHash(userId).slice(0, 32).split('')
  hex[12] = '4'
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`
}

export class StorePurchaseService {
  private static activeEntitlement({
    userId,
    videoId,
    seasonId,
  }: {
    userId: StringOrObjectId
    videoId: StringOrObjectId
    seasonId?: StringOrObjectId | null
  }) {
    return ContentEntitlementModel.findOne({
      userId,
      videoId,
      seasonId: seasonId ?? null,
      status: 'active',
      accessEndsAt: { $gt: new Date() },
    })
  }

  private static appleAccountTokenHint(signedTransactionInfo?: string) {
    if (!signedTransactionInfo || signedTransactionInfo.length > 100_000) return undefined
    const segments = signedTransactionInfo.split('.')
    if (segments.length !== 3) return undefined
    try {
      const payload = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8')) as {
        appAccountToken?: unknown
      }
      return typeof payload.appAccountToken === 'string' && UUID_PATTERN.test(payload.appAccountToken)
        ? payload.appAccountToken
        : undefined
    } catch {
      return undefined
    }
  }

  private static productId(
    provider: StoreProvider,
    target: PurchaseTarget,
    format: 'standard' | 'vertical' | 'short-film' = 'standard',
  ) {
    if (provider === 'apple') {
      return target === 'season'
        ? format === 'vertical' ? env.APPLE_VERTICAL_SEASON_PRODUCT_ID : env.APPLE_SEASON_PRODUCT_ID
        : format === 'short-film' ? env.APPLE_SHORTFILM_PRODUCT_ID
        : env.APPLE_MOVIE_PRODUCT_ID
    }
    return target === 'season'
      ? format === 'vertical' ? env.GOOGLE_VERTICAL_SEASON_PRODUCT_ID : env.GOOGLE_SEASON_PRODUCT_ID
      : format === 'short-film' ? env.GOOGLE_SHORTFILM_PRODUCT_ID
      : env.GOOGLE_MOVIE_PRODUCT_ID
  }

  private static async resolveTarget(videoId: string, seasonId?: string) {
    const video = await VideoModel.findById(videoId).select(
      'type format vidClass isReeplayOriginal title active',
    )
    if (!video || !video.active) throw new OperationalError('Content is unavailable', 404)
    if (video.vidClass !== 'premium') {
      throw new OperationalError('Only premium content requires payment', 400)
    }

    if (video.type === 'series') {
      if (!seasonId) throw new OperationalError('Select a season to continue', 400)
      const season = await SeasonModel.findOne({ _id: seasonId, video: video._id }).select(
        '_id serial_number video',
      )
      if (!season) throw new OperationalError('Season was not found for this series', 404)
      return { video, season, target: 'season' as const, format: video.format ?? 'standard' }
    }

    if (seasonId) throw new OperationalError('A season is only valid for series', 400)
    return { video, season: null, target: 'movie' as const, format: video.format ?? 'standard' }
  }

  static getProductsForContent = async ({
    currentUser,
    videoId,
    seasonId,
  }: {
    currentUser: LoggedInUser
    videoId: string
    seasonId?: string
  }) => {
    const { video, season, target, format } = await this.resolveTarget(videoId, seasonId)
    const canPurchase = Boolean(currentUser._id) && currentUser.role !== 'guest'
    return {
      target,
      videoId: video._id,
      seasonId: season?._id ?? null,
      accessDays: env.CONTENT_ACCESS_DAYS,
      referencePrice: {
        amount:
          target === 'season'
            ? (season?.storePriceUsd ?? (format === 'vertical' ? env.VERTICAL_SEASON_PRICE_USD : env.PREMIUM_SEASON_PRICE_USD))
            : env.PREMIUM_MOVIE_PRICE_USD,
        currency: 'USD',
      },
      products: {
        apple: this.productId('apple', target, format),
        google: this.productId('google', target, format),
      },
      // Product identifiers are safe to expose to guest sessions and are
      // required for StoreKit/Play Billing to return the localized display
      // price. Account tokens remain unavailable until the user signs in.
      accountTokens: canPurchase
        ? {
            apple: appleAccountToken(currentUser._id),
            google: accountHash(currentUser._id),
          }
        : null,
    }
  }

  static createPurchaseIntent = async ({
    currentUser,
    provider,
    videoId,
    seasonId,
  }: {
    currentUser: LoggedInUser
    provider: StoreProvider
    videoId: string
    seasonId?: string
  }) => {
    denyGuestUser(currentUser)
    const { video, season, target, format } = await this.resolveTarget(videoId, seasonId)
    const activeEntitlement = await this.activeEntitlement({
      userId: currentUser._id,
      videoId: video._id,
      seasonId: season?._id,
    })
    if (activeEntitlement) {
      throw new OperationalError('Content access is already active', 409)
    }
    const productId = this.productId(provider, target, format)
    const expiresAt = new Date(Date.now() + PURCHASE_INTENT_LIFETIME_MS)
    const accountToken = provider === 'apple' ? crypto.randomUUID() : undefined
    const intent = await StorePurchaseIntentModel.create({
      userId: currentUser._id,
      videoId: video._id,
      seasonId: season?._id ?? null,
      provider,
      target,
      productId,
      accountToken,
      expiresAt,
    })
    return {
      intentId: intent._id,
      provider,
      target,
      productId,
      accountToken,
      videoId: video._id,
      seasonId: season?._id ?? null,
      expiresAt,
    }
  }

  private static appleApiClient(environment: Environment) {
    if (!env.APPLE_IAP_ISSUER_ID || !env.APPLE_IAP_KEY_ID || !env.APPLE_IAP_PRIVATE_KEY_BASE64) {
      throw new OperationalError('Apple purchase verification is not configured', 503)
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

  private static verifyApple = async (
    input: StorePurchaseInput,
  ): Promise<VerifiedStoreTransaction> => {
    if (!input.transactionId) throw new OperationalError('Apple transactionId is required', 400)
    let signedTransactionInfo = input.purchaseToken
    let environment: Environment | undefined

    // react-native-iap v14 supplies Apple's signed StoreKit 2 transaction as
    // purchaseToken. Verify that JWS directly so a completed device purchase
    // does not depend on App Store Server API key availability. Older app
    // builds that send only a transaction ID retain the server API fallback.
    if (signedTransactionInfo) {
      for (const candidate of [Environment.SANDBOX, Environment.PRODUCTION]) {
        let payload
        try {
          payload = await verifyAppleSignedTransaction(signedTransactionInfo, candidate)
        } catch (error) {
          if (error instanceof OperationalError && error.statusCode !== 400) throw error
          continue
        }

        // Signature/environment selection is complete. Keep all business-rule
        // failures outside the environment-probing catch so the client receives
        // the real rejection instead of a misleading signature error.
        environment = candidate
        if (payload.productId !== input.productId || payload.transactionId !== input.transactionId) {
          throw new OperationalError('Apple purchase details do not match', 403)
        }
        if (payload.revocationDate) throw new OperationalError('Apple purchase was refunded', 403)
        const expectedAccountToken =
          input.expectedAppleAccountToken ?? appleAccountToken(input.currentUser._id)
        if (payload.appAccountToken !== expectedAccountToken) {
          throw new OperationalError('Apple purchase belongs to a different Reeplay order', 403)
        }
        if (!payload.purchaseDate) {
          throw new OperationalError('Apple returned incomplete transaction information', 502)
        }
        return {
          transactionId: payload.transactionId,
          productId: payload.productId,
          purchasedAt: new Date(payload.purchaseDate),
          environment: payload.environment,
          storefront: payload.storefront,
          price: typeof payload.price === 'number' ? payload.price / 1000 : undefined,
          currency: payload.currency,
          pricingSource:
            typeof payload.price === 'number' && payload.currency ? 'store' : 'reference',
          raw: payload as Record<string, unknown>,
        }
      }
      // If a device-delivered JWS cannot be verified, retrieve the same
      // transaction directly from Apple's authenticated Server API. This is
      // particularly useful for recovering an unfinished StoreKit transaction
      // emitted by an older client build.
    }

    let result: { signedTransactionInfo?: string } | undefined
    let appleCredentialsRejected = false
    for (const candidate of [Environment.SANDBOX, Environment.PRODUCTION]) {
      try {
        result = await this.appleApiClient(candidate).getTransactionInfo(input.transactionId)
        environment = candidate
        break
      } catch (error) {
        const status = (error as { httpStatusCode?: number }).httpStatusCode
        if (status === 404) continue
        if (status === 401 || status === 403) {
          appleCredentialsRejected = true
          continue
        }
        throw new OperationalError('Apple could not verify this purchase', 400)
      }
    }
    if (!result?.signedTransactionInfo || !environment) {
      if (appleCredentialsRejected) {
        throw new OperationalError('Apple purchase verification credentials were rejected', 503)
      }
      throw new OperationalError('Apple could not verify this purchase', 400)
    }
    signedTransactionInfo = result.signedTransactionInfo
    const payload = await verifyAppleSignedTransaction(signedTransactionInfo, environment)
    if (payload.productId !== input.productId || payload.transactionId !== input.transactionId) {
      throw new OperationalError('Apple purchase details do not match', 403)
    }
    if (payload.revocationDate) throw new OperationalError('Apple purchase was refunded', 403)
    const expectedAccountToken =
      input.expectedAppleAccountToken ?? appleAccountToken(input.currentUser._id)
    if (payload.appAccountToken !== expectedAccountToken) {
      throw new OperationalError('Apple purchase belongs to a different Reeplay order', 403)
    }
    if (!payload.transactionId || !payload.productId || !payload.purchaseDate) {
      throw new OperationalError('Apple returned incomplete transaction information', 502)
    }
    return {
      transactionId: payload.transactionId,
      productId: payload.productId,
      purchasedAt: new Date(payload.purchaseDate),
      environment: payload.environment,
      storefront: payload.storefront,
      price: typeof payload.price === 'number' ? payload.price / 1000 : undefined,
      currency: payload.currency,
      pricingSource:
        typeof payload.price === 'number' && payload.currency ? 'store' : 'reference',
      raw: payload as Record<string, unknown>,
    }
  }

  private static googleAuth() {
    if (!env.GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64) {
      throw new OperationalError('Google Play purchase verification is not configured', 503)
    }
    const credentials = JSON.parse(
      Buffer.from(env.GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'),
    )
    return new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    })
  }

  private static verifyGooglePubSubAuthorization = async (authorization?: string) => {
    const audience = env.GOOGLE_PUBSUB_AUDIENCE
    const expectedEmail = env.GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT_EMAIL
    if (!audience && !expectedEmail) return
    if (!audience || !expectedEmail) {
      throw new OperationalError('Google Pub/Sub authentication is not fully configured', 503)
    }

    const match = authorization?.match(/^Bearer\s+(.+)$/i)
    if (!match?.[1]) throw new OperationalError('Google Pub/Sub authorization is required', 401)

    try {
      const ticket = await new OAuth2Client().verifyIdToken({
        idToken: match[1],
        audience,
      })
      const payload = ticket.getPayload()
      if (!payload?.email_verified || payload.email !== expectedEmail) {
        throw new Error('Unexpected Pub/Sub push identity')
      }
    } catch {
      throw new OperationalError('Google Pub/Sub authorization is invalid', 401)
    }
  }

  private static verifyGoogle = async (
    input: StorePurchaseInput,
  ): Promise<VerifiedStoreTransaction> => {
    if (!input.purchaseToken) throw new OperationalError('Google purchaseToken is required', 400)
    const accessToken = await this.googleAuth().getAccessToken()
    const url =
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/` +
      `${encodeURIComponent(env.GOOGLE_PLAY_PACKAGE_NAME)}/purchases/products/` +
      `${encodeURIComponent(input.productId)}/tokens/${encodeURIComponent(input.purchaseToken)}`
    const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
    if (!response.ok) throw new OperationalError('Google Play could not verify this purchase', 400)
    const payload = (await response.json()) as Record<string, any>
    if (payload.purchaseState !== 0) {
      throw new OperationalError('Google Play purchase is not completed', 409)
    }
    if (payload.productId && payload.productId !== input.productId) {
      throw new OperationalError('Google Play product does not match', 403)
    }
    if (payload.obfuscatedExternalAccountId !== accountHash(input.currentUser._id)) {
      throw new OperationalError('Google Play purchase belongs to a different Reeplay account', 403)
    }
    if (input.intentId) {
      const storeIntentId = payload.obfuscatedExternalProfileId
      if (storeIntentId && storeIntentId !== input.intentId) {
        throw new OperationalError('Google Play purchase belongs to a different content order', 403)
      }
      if (!storeIntentId && !input.legacyPurchase) {
        throw new OperationalError('Google Play purchase is missing its content order', 409)
      }
    }
    const regionalPrice = await GooglePlayCatalogPricingService.getRegionalPrice({
      productId: input.productId,
      regionCode: payload.regionCode,
      accessToken,
    })
    return {
      transactionId: payload.orderId ?? crypto.createHash('sha256').update(input.purchaseToken).digest('hex'),
      orderId: payload.orderId,
      productId: input.productId,
      purchasedAt: new Date(Number(payload.purchaseTimeMillis)),
      environment: payload.purchaseType === 0 ? 'Test' : 'Production',
      storefront: payload.regionCode,
      price: regionalPrice?.amount,
      currency: regionalPrice?.currency,
      pricingSource: regionalPrice ? 'regional-catalog' : 'reference',
      raw: payload,
    }
  }

  /**
   * A consumable can remain owned when Railway granted access but the app was
   * closed before Google Play received finishTransaction/consume. Purchase
   * intents are deliberately short-lived, so recovery must use the durable,
   * verified purchase record rather than requiring that old intent to exist.
   */
  private static recoverVerifiedGooglePurchase = async (input: StorePurchaseInput) => {
    if (input.provider !== 'google' || !input.recovery || !input.purchaseToken) return null

    const purchaseTokenHash = crypto.createHash('sha256').update(input.purchaseToken).digest('hex')
    const existingPurchase = await StorePurchaseModel.findOne({
      provider: 'google',
      purchaseTokenHash,
    })
    if (!existingPurchase) return null

    // Re-check Play before authorizing the device to consume this token. The
    // intent is intentionally omitted here because it may already have expired.
    await this.verifyGoogle({ ...input, intentId: undefined })

    if (existingPurchase.userId.toString() !== input.currentUser._id.toString()) {
      throw new OperationalError('This store transaction has already been claimed', 409)
    }
    if (existingPurchase.productId !== input.productId) {
      throw new OperationalError('Google Play product does not match', 403)
    }
    if (existingPurchase.status === 'revoked') {
      throw new OperationalError('This Google Play purchase was revoked', 403)
    }

    const entitlement = await ContentEntitlementModel.findOne({
      userId: input.currentUser._id,
      videoId: existingPurchase.videoId,
      seasonId: existingPurchase.seasonId ?? null,
    })
    if (!entitlement) {
      throw new OperationalError('The existing purchase entitlement could not be restored', 409)
    }

    return { entitlement, duplicate: true, recovered: true }
  }

  private static grantEntitlement = async ({
    currentUser,
    provider,
    videoId,
    seasonId,
    transaction,
  }: StorePurchaseInput & { videoId: string; transaction: VerifiedStoreTransaction }) => {
    const now = new Date()
    const existing = await ContentEntitlementModel.findOne({
      userId: currentUser._id,
      videoId,
      seasonId: seasonId ?? null,
    })
    if (existing?.status === 'active' && existing.accessEndsAt > now) return existing
    const accessEndsAt = addAccessDays(now)
    return ContentEntitlementModel.findOneAndUpdate(
      { userId: currentUser._id, videoId, seasonId: seasonId ?? null },
      {
        $set: {
          entitlementType: seasonId ? 'season' : 'movie',
          purchaseSource: provider,
          latestTransactionId: transaction.transactionId,
          accessStartsAt: existing?.accessStartsAt ?? now,
          accessEndsAt,
          status: 'active',
        },
        $unset: { revokedAt: 1, revocationReason: 1 },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )
  }

  static verifyAndGrant = async (input: StorePurchaseInput) => {
    denyGuestUser(input.currentUser)

    const recoveredGooglePurchase = await this.recoverVerifiedGooglePurchase(input)
    if (recoveredGooglePurchase) return recoveredGooglePurchase

    let purchaseIntent: any = null
    let videoId = input.videoId
    let seasonId = input.seasonId

    if (input.intentId) {
      purchaseIntent = await StorePurchaseIntentModel.findById(input.intentId)
    } else if (input.provider === 'apple') {
      // StoreKit may redeliver a completed transaction after the app restarts,
      // when its in-memory intent ID is no longer available. The unverified JWS
      // payload is used only to find the candidate order. verifyApple later
      // validates the signature and requires the signed token to equal this
      // exact order token before any entitlement is granted.
      const accountTokenHint = this.appleAccountTokenHint(input.purchaseToken)
      if (accountTokenHint) {
        purchaseIntent = await StorePurchaseIntentModel.findOne({
          userId: input.currentUser._id,
          provider: 'apple',
          accountToken: accountTokenHint,
        })
      }
    } else if (input.provider === 'google' && input.recovery && !input.videoId) {
      // Older Android builds can surface an empty obfuscated profile ID for an
      // unfinished consumable and consequently omit both intentId and videoId.
      // Those builds still create a fresh, title-specific intent immediately
      // before Play reports AlreadyOwned. Recover only that user's newest live
      // pending intent for this exact product; Google account verification and
      // the legacy-purchase flag are still enforced below.
      purchaseIntent = await StorePurchaseIntentModel.findOne({
        userId: input.currentUser._id,
        provider: 'google',
        productId: input.productId,
        status: 'pending',
        expiresAt: { $gt: new Date() },
      }).sort({ createdAt: -1 })
    }

    if (purchaseIntent) {
      if (!purchaseIntent || purchaseIntent.userId.toString() !== input.currentUser._id.toString()) {
        throw new OperationalError('Purchase order was not found for this account', 404)
      }
      if (purchaseIntent.provider !== input.provider) {
        throw new OperationalError('Purchase order belongs to a different store', 400)
      }
      if (purchaseIntent.status === 'cancelled' || purchaseIntent.expiresAt <= new Date()) {
        throw new OperationalError('Purchase order has expired. Please try again', 409)
      }
      videoId = purchaseIntent.videoId.toString()
      seasonId = purchaseIntent.seasonId?.toString()
    } else if (input.intentId) {
      throw new OperationalError('Purchase order was not found for this account', 404)
    }

    if (!videoId) throw new OperationalError('videoId is required', 400)
    const { target, season, video, format } = await this.resolveTarget(videoId, seasonId)
    if (input.productId !== this.productId(input.provider, target, format)) {
      throw new OperationalError('Incorrect store product for this content', 400)
    }
    if (
      purchaseIntent &&
      (purchaseIntent.productId !== input.productId || purchaseIntent.target !== target)
    ) {
      throw new OperationalError('Purchase order details do not match this content', 403)
    }
    const transaction =
      input.provider === 'apple'
        ? await this.verifyApple({
            ...input,
            videoId,
            seasonId,
            expectedAppleAccountToken:
              purchaseIntent?.accountToken ?? appleAccountToken(input.currentUser._id),
          })
        : await this.verifyGoogle({
            ...input,
            intentId: input.intentId ?? purchaseIntent?._id.toString(),
            videoId,
            seasonId,
          })

    const existingPurchase = await StorePurchaseModel.findOne({
      provider: input.provider,
      transactionId: transaction.transactionId,
    })
    if (existingPurchase) {
      if (existingPurchase.userId.toString() !== input.currentUser._id.toString()) {
        throw new OperationalError('This store transaction has already been claimed', 409)
      }
      const sameVideo = existingPurchase.videoId.toString() === videoId
      const existingSeasonId = existingPurchase.seasonId?.toString()
      const sameSeason = (existingSeasonId ?? null) === (season?._id.toString() ?? null)
      if (!sameVideo || !sameSeason) {
        throw new OperationalError('This store transaction is already linked to another title', 409)
      }
      const entitlement = await ContentEntitlementModel.findOne({
        userId: input.currentUser._id,
        videoId,
        seasonId: season?._id ?? null,
      })
      if (!entitlement) {
        throw new OperationalError('The existing purchase entitlement could not be restored', 409)
      }
      if (purchaseIntent && purchaseIntent.status !== 'verified') {
        purchaseIntent.status = 'verified'
        purchaseIntent.transactionId = transaction.transactionId
        purchaseIntent.verifiedAt = new Date()
        await purchaseIntent.save()
      }
      return { entitlement, duplicate: true }
    }

    const referencePrice =
      target === 'season'
        ? (season?.storePriceUsd ?? (format === 'vertical' ? env.VERTICAL_SEASON_PRICE_USD : env.PREMIUM_SEASON_PRICE_USD))
        : env.PREMIUM_MOVIE_PRICE_USD
    const grossAmount = transaction.price ?? referencePrice
    const currency = transaction.currency ?? 'USD'
    const accounting = await RevenueAccountingService.calculate({
      grossAmount,
      provider: input.provider,
      pricingSource:
        transaction.pricingSource ?? (transaction.price === undefined ? 'reference' : 'store'),
      currency,
      storefront: transaction.storefront,
    })
    const activeEntitlement = await this.activeEntitlement({
      userId: input.currentUser._id,
      videoId,
      seasonId: season?._id,
    })
    const classification = activeEntitlement ? 'duplicate-active-entitlement' : 'sale'
    const purchase = await StorePurchaseModel.create({
      userId: input.currentUser._id,
      purchaseIntentId: purchaseIntent?._id,
      videoId,
      seasonId: season?._id ?? null,
      provider: input.provider,
      transactionId: transaction.transactionId,
      productId: transaction.productId,
      purchaseTokenHash: input.purchaseToken
        ? crypto.createHash('sha256').update(input.purchaseToken).digest('hex')
        : undefined,
      status: 'processing',
      purchasedAt: transaction.purchasedAt,
      storeEnvironment: transaction.environment,
      storeOrderId: transaction.orderId,
      storefront: transaction.storefront,
      isTestTransaction: isTestStoreTransaction(input.provider, transaction.environment),
      classification,
      price: grossAmount,
      currency,
      target,
      contentTitle: video.title,
      contentType: video.type,
      seasonNumber: season?.serial_number,
      accounting,
      rawStorePayload: transaction.raw,
    })
    try {
      if (activeEntitlement) {
        purchase.status = 'verified'
        purchase.verifiedAt = new Date()
        await purchase.save()
        if (purchaseIntent) {
          purchaseIntent.status = 'verified'
          purchaseIntent.transactionId = transaction.transactionId
          purchaseIntent.verifiedAt = new Date()
          await purchaseIntent.save()
        }
        return {
          entitlement: activeEntitlement,
          duplicate: true,
          duplicateActiveEntitlement: true,
        }
      }
      const entitlement = await this.grantEntitlement({
        ...input,
        videoId,
        seasonId: season?._id.toString(),
        transaction,
      })
      purchase.status = 'verified'
      purchase.verifiedAt = new Date()
      await purchase.save()
      if (purchaseIntent) {
        purchaseIntent.status = 'verified'
        purchaseIntent.transactionId = transaction.transactionId
        purchaseIntent.verifiedAt = new Date()
        await purchaseIntent.save()
      }
      return { entitlement, duplicate: false }
    } catch (error) {
      await StorePurchaseModel.deleteOne({ _id: purchase._id, status: 'processing' })
      throw error
    }
  }

  static hasAccess = async ({
    currentUserId,
    videoId,
    seasonId,
  }: {
    currentUserId: StringOrObjectId
    videoId: string
    seasonId?: string
  }) => {
    const entitlement = await ContentEntitlementModel.findOne({
      userId: currentUserId,
      videoId,
      seasonId: seasonId ?? null,
      status: 'active',
      accessEndsAt: { $gt: new Date() },
    }).select('accessEndsAt purchaseSource entitlementType')
    return {
      canView: Boolean(entitlement),
      accessEndsAt: entitlement?.accessEndsAt ?? null,
      purchaseSource: entitlement?.purchaseSource ?? null,
    }
  }

  private static revokePurchase = async (purchase: any, reason: string) => {
    purchase.status = 'revoked'
    purchase.revokedAt = new Date()
    purchase.revocationReason = reason
    await purchase.save()
    await ContentEntitlementModel.updateOne(
      {
        userId: purchase.userId,
        videoId: purchase.videoId,
        seasonId: purchase.seasonId ?? null,
        latestTransactionId: purchase.transactionId,
      },
      { $set: { status: 'revoked', revokedAt: new Date(), revocationReason: reason } },
    )
  }

  static reconcileAppleNotification = async (signedPayload: string) => {
    if (!signedPayload) throw new OperationalError('signedPayload is required', 400)
    const { environment, notification, transaction } =
      await verifyAppleSignedNotification(signedPayload)
    if (notification.version !== '2.0') {
      throw new OperationalError('Only App Store Server Notifications V2 are supported', 400)
    }
    if (!notification.notificationUUID) {
      throw new OperationalError('Apple notification UUID is required', 400)
    }

    const notificationId = notification.notificationUUID
    const notificationType = String(notification.notificationType ?? 'UNKNOWN')
    const existingEvent = await StoreNotificationModel.exists({
      provider: 'apple',
      notificationId,
    })
    if (existingEvent) return { duplicate: true }

    let outcome: 'ignored' | 'recorded' | 'revoked' = 'ignored'
    let revoked = false
    const transactionId = transaction?.transactionId
    if (transactionId) {
      const purchase = await StorePurchaseModel.findOne({
        provider: 'apple',
        transactionId,
      })
      if (purchase) {
        outcome = 'recorded'
        if (transaction.revocationDate || ['REFUND', 'REVOKE'].includes(notificationType)) {
          await this.revokePurchase(purchase, notificationType)
          outcome = 'revoked'
          revoked = true
        }
      }
    }

    try {
      await StoreNotificationModel.create({
        provider: 'apple',
        notificationId,
        notificationType,
        environment,
        transactionId,
        outcome,
      })
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return { duplicate: true }
      throw error
    }

    if (!transactionId) return { ignored: true, revoked: false }
    return { ignored: outcome === 'ignored', revoked }
  }

  static reconcileGoogleNotification = async (encodedData: string, authorization?: string) => {
    await this.verifyGooglePubSubAuthorization(authorization)
    if (!encodedData) throw new OperationalError('Google Pub/Sub data is required', 400)
    let notification: Record<string, any>
    try {
      notification = JSON.parse(Buffer.from(encodedData, 'base64').toString('utf8'))
    } catch {
      throw new OperationalError('Google Pub/Sub data is invalid', 400)
    }
    if (notification.packageName !== env.GOOGLE_PLAY_PACKAGE_NAME) {
      throw new OperationalError('Google notification belongs to a different app', 403)
    }
    if (notification.testNotification) return { ignored: true, test: true }

    const productNotification = notification.oneTimeProductNotification
    const voidedNotification = notification.voidedPurchaseNotification
    const purchaseToken = productNotification?.purchaseToken ?? voidedNotification?.purchaseToken
    const notifiedProductId = productNotification?.sku
    if (!purchaseToken || (!productNotification && !voidedNotification)) return { ignored: true }

    const tokenHash = crypto.createHash('sha256').update(purchaseToken).digest('hex')
    const purchase = await StorePurchaseModel.findOne({
      provider: 'google',
      ...(notifiedProductId ? { productId: notifiedProductId } : {}),
      purchaseTokenHash: tokenHash,
    }).select('+purchaseTokenHash')
    if (!purchase) return { ignored: true }
    if (purchase.status === 'revoked') return { revoked: true, duplicate: true }

    const accessToken = await this.googleAuth().getAccessToken()
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(env.GOOGLE_PLAY_PACKAGE_NAME)}/purchases/products/${encodeURIComponent(purchase.productId)}/tokens/${encodeURIComponent(purchaseToken)}`
    const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
    if (!response.ok) throw new OperationalError('Google notification could not be verified', 400)
    const state = (await response.json()) as Record<string, any>
    const storeHasRevokedPurchase = Number(state.purchaseState) !== 0
    const notificationReportsRevocation =
      Boolean(voidedNotification) || Number(productNotification?.notificationType) === 2

    if (notificationReportsRevocation && !storeHasRevokedPurchase) {
      throw new OperationalError('Google Play has not confirmed the revocation yet', 409)
    }
    if (storeHasRevokedPurchase) {
      const reason = voidedNotification
        ? `Google voided purchase (refund type ${voidedNotification.refundType ?? 'unknown'})`
        : `Google notification ${productNotification?.notificationType ?? 'unknown'}`
      await this.revokePurchase(purchase, reason)
      return { revoked: true }
    }
    return { revoked: false }
  }
}
