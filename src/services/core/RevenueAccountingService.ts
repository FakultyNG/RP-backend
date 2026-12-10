import { RevenueSettingsModel } from '../../models/revenueSettings.model'
import { StringOrObjectId } from '../../types'
import { OperationalError } from '../../utils/OperationalError'

export type RevenueSettingsInput = {
  taxPercent: number
  appleStoreFeePercent: number
  googleStoreFeePercent: number
  reeplayPercent: number
  contentOwnerPercent: number
  distributorPercent: number
}

export type RevenueProvider = 'apple' | 'google'

export const GOOGLE_NAIRA_MOVIE_REVENUE = {
  customerPrice: 990,
  customerCurrency: 'NGN',
  accountingGrossUsd: 0.66,
  accountingFeeUsd: 0.1,
} as const

export const isGoogleNairaMoviePurchase = ({
  provider,
  target,
  amount,
  currency,
}: {
  provider: string
  target?: string | null
  amount?: number | null
  currency?: string | null
}) =>
  provider === 'google' &&
  target === 'movie' &&
  Number(amount) === GOOGLE_NAIRA_MOVIE_REVENUE.customerPrice &&
  currency?.toUpperCase() === GOOGLE_NAIRA_MOVIE_REVENUE.customerCurrency

const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

export class RevenueAccountingService {
  static getSettings = async () =>
    RevenueSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { key: 'global' } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean()

  static validateSettings(input: RevenueSettingsInput) {
    const values = Object.values(input)
    if (values.some(value => !Number.isFinite(value) || value < 0 || value > 100)) {
      throw new OperationalError('All reconciliation percentages must be between 0 and 100', 400)
    }
    const allocationTotal =
      input.reeplayPercent + input.contentOwnerPercent + input.distributorPercent
    if (Math.abs(allocationTotal - 100) > 0.001) {
      throw new OperationalError(
        'Reeplay, content owner and distributor percentages must total 100',
        400,
      )
    }
  }

  static updateSettings = async (input: RevenueSettingsInput, updatedBy: StringOrObjectId) => {
    this.validateSettings(input)
    return RevenueSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $set: { ...input, updatedBy, effectiveAt: new Date() } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean()
  }

  static calculate = async ({
    grossAmount,
    provider,
    source = 'purchase',
    pricingSource,
    currency,
    storefront,
    storeFeeAmountOverride,
  }: {
    grossAmount: number
    provider: RevenueProvider
    source?: 'purchase' | 'historical-estimate'
    pricingSource: 'store' | 'regional-catalog' | 'reference'
    currency?: string
    storefront?: string
    storeFeeAmountOverride?: number
  }) => {
    const settings = await this.getSettings()
    const gross = roundMoney(Math.max(0, grossAmount))
    const storeFeePercent =
      provider === 'apple' ? settings.appleStoreFeePercent : settings.googleStoreFeePercent
    // Google Play applies Nigeria VAT to NG storefront purchases. Keep this
    // as a scoped default only; administrators can correct the transaction VAT
    // when the provider's settlement report supplies a different amount.
    const isGoogleNigeria =
      provider === 'google' &&
      currency?.toUpperCase() === 'NGN' &&
      ['NG', 'NGA'].includes(storefront?.toUpperCase() ?? '')
    const taxPercent = isGoogleNigeria ? 7.5 : settings.taxPercent
    const taxAmount = roundMoney(gross * (taxPercent / 100))
    const storeFeeAmount =
      storeFeeAmountOverride === undefined
        ? roundMoney(gross * (storeFeePercent / 100))
        : roundMoney(Math.max(0, storeFeeAmountOverride))
    const distributableAmount = roundMoney(Math.max(0, gross - taxAmount - storeFeeAmount))

    return {
      source,
      pricingSource,
      currency: currency?.toUpperCase(),
      grossAmount: gross,
      taxAmount,
      taxSource: 'default',
      storeFeeAmount,
      distributableAmount,
      reeplayAmount: roundMoney(distributableAmount * (settings.reeplayPercent / 100)),
      contentOwnerAmount: roundMoney(distributableAmount * (settings.contentOwnerPercent / 100)),
      distributorAmount: roundMoney(distributableAmount * (settings.distributorPercent / 100)),
      taxPercent,
      storeFeePercent,
      reeplayPercent: settings.reeplayPercent,
      contentOwnerPercent: settings.contentOwnerPercent,
      distributorPercent: settings.distributorPercent,
      settingsEffectiveAt: settings.effectiveAt ?? settings.createdAt,
    }
  }

  static updateTransactionTax = async ({
    purchase,
    taxAmount,
  }: {
    purchase: any
    taxAmount: number
  }) => {
    const existing = purchase.accounting ?? {}
    const grossAmount = roundMoney(Math.max(0, Number(existing.grossAmount ?? purchase.price ?? 0)))
    const storeFeeAmount = roundMoney(Math.max(0, Number(existing.storeFeeAmount ?? 0)))
    if (!Number.isFinite(taxAmount) || taxAmount < 0 || taxAmount > grossAmount) {
      throw new OperationalError('VAT amount must be between zero and the transaction gross amount', 400)
    }
    const normalizedTax = roundMoney(taxAmount)
    const distributableAmount = roundMoney(
      Math.max(0, grossAmount - normalizedTax - storeFeeAmount),
    )
    const reeplayPercent = Number(existing.reeplayPercent ?? 0)
    const contentOwnerPercent = Number(existing.contentOwnerPercent ?? 0)
    const distributorPercent = Number(existing.distributorPercent ?? 0)
    const taxPercent = grossAmount ? roundMoney((normalizedTax / grossAmount) * 100) : 0

    return {
      ...existing,
      grossAmount,
      taxAmount: normalizedTax,
      taxSource: 'manual',
      taxPercent,
      storeFeeAmount,
      distributableAmount,
      reeplayAmount: roundMoney(distributableAmount * (reeplayPercent / 100)),
      contentOwnerAmount: roundMoney(distributableAmount * (contentOwnerPercent / 100)),
      distributorAmount: roundMoney(distributableAmount * (distributorPercent / 100)),
    }
  }
}
