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
  customerPrice: 350,
  customerCurrency: 'NGN',
  accountingGrossUsd: 0.23,
  accountingFeeUsd: 0.04,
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
    storeFeeAmountOverride,
  }: {
    grossAmount: number
    provider: RevenueProvider
    source?: 'purchase' | 'historical-estimate'
    pricingSource: 'store' | 'regional-catalog' | 'reference'
    currency?: string
    storeFeeAmountOverride?: number
  }) => {
    const settings = await this.getSettings()
    const gross = roundMoney(Math.max(0, grossAmount))
    const storeFeePercent =
      provider === 'apple' ? settings.appleStoreFeePercent : settings.googleStoreFeePercent
    const taxAmount = roundMoney(gross * (settings.taxPercent / 100))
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
      storeFeeAmount,
      distributableAmount,
      reeplayAmount: roundMoney(distributableAmount * (settings.reeplayPercent / 100)),
      contentOwnerAmount: roundMoney(distributableAmount * (settings.contentOwnerPercent / 100)),
      distributorAmount: roundMoney(distributableAmount * (settings.distributorPercent / 100)),
      taxPercent: settings.taxPercent,
      storeFeePercent,
      reeplayPercent: settings.reeplayPercent,
      contentOwnerPercent: settings.contentOwnerPercent,
      distributorPercent: settings.distributorPercent,
      settingsEffectiveAt: settings.effectiveAt ?? settings.createdAt,
    }
  }
}
