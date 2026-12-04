import { GoogleAuth } from 'google-auth-library'
import env from '../../env'

export type RegionalCatalogPrice = {
  amount: number
  currency: string
  regionCode: string
}

type GoogleMoney = {
  currencyCode?: string
  currency?: string
  units?: string | number
  nanos?: number
  priceMicros?: string
}

const parseMoney = (money?: GoogleMoney) => {
  if (!money) return null
  if (money.priceMicros !== undefined && money.currency) {
    const amount = Number(money.priceMicros) / 1_000_000
    return Number.isFinite(amount) ? { amount, currency: money.currency } : null
  }
  const units = Number(money.units ?? 0)
  const nanos = Number(money.nanos ?? 0)
  const amount = units + nanos / 1_000_000_000
  const currency = money.currencyCode ?? money.currency
  return currency && Number.isFinite(amount) ? { amount, currency } : null
}

export class GooglePlayCatalogPricingService {
  private static googleAuth() {
    if (!env.GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64) return null
    const credentials = JSON.parse(
      Buffer.from(env.GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'),
    )
    return new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    })
  }

  static fromOneTimeProduct(payload: Record<string, any>, regionCode: string) {
    const region = regionCode.toUpperCase()
    const options = Array.isArray(payload.purchaseOptions) ? payload.purchaseOptions : []
    const option =
      options.find(
        (candidate: any) =>
          candidate?.state === 'ACTIVE' &&
          (candidate?.buyOption?.legacyCompatible === true || candidate?.buyOption),
      ) ?? options.find((candidate: any) => candidate?.state === 'ACTIVE')
    const regionalConfig = option?.regionalPricingAndAvailabilityConfigs?.find(
      (candidate: any) => candidate?.regionCode?.toUpperCase() === region,
    )
    const parsed = parseMoney(regionalConfig?.price)
    return parsed ? { ...parsed, regionCode: region } : null
  }

  static fromLegacyProduct(payload: Record<string, any>, regionCode: string) {
    const region = regionCode.toUpperCase()
    const prices = payload.prices ?? {}
    const regionalPrice = prices[region] ?? prices[region.toLowerCase()]
    const parsed = parseMoney(regionalPrice)
    return parsed ? { ...parsed, regionCode: region } : null
  }

  static getRegionalPrice = async ({
    productId,
    regionCode,
    accessToken,
  }: {
    productId: string
    regionCode?: string
    accessToken?: string | null
  }): Promise<RegionalCatalogPrice | null> => {
    if (!regionCode) return null
    let token = accessToken
    if (!token) token = (await this.googleAuth()?.getAccessToken()) ?? null
    if (!token) return null

    const base = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications'
    const packageName = encodeURIComponent(env.GOOGLE_PLAY_PACKAGE_NAME)
    const encodedProduct = encodeURIComponent(productId)
    const headers = { Authorization: `Bearer ${token}` }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 3_000)
    timeout.unref?.()

    try {
      const modernResponse = await fetch(
        `${base}/${packageName}/oneTimeProducts/${encodedProduct}`,
        { headers, signal: controller.signal },
      )
      if (modernResponse.ok) {
        const payload = (await modernResponse.json()) as Record<string, any>
        const price = this.fromOneTimeProduct(payload, regionCode)
        if (price) return price
      }

      const legacyResponse = await fetch(
        `${base}/${packageName}/inappproducts/${encodedProduct}`,
        { headers, signal: controller.signal },
      )
      if (!legacyResponse.ok) return null
      return this.fromLegacyProduct(
        (await legacyResponse.json()) as Record<string, any>,
        regionCode,
      )
    } catch {
      // Purchase verification must remain available if catalogue pricing is
      // temporarily unavailable. The record stays explicitly reference-priced.
      return null
    } finally {
      clearTimeout(timeout)
    }
  }
}
