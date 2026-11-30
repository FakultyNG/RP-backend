import { PlatformSettingsModel } from '../../models/platformSettings.model'
import { Password } from '../../utils/Password'
import { StringOrObjectId } from '../../types'

// High-entropy one-time bootstrap credential. Rotate it from Super Admin Settings.
const GIFT_CARD_BOOTSTRAP_CODE_HASH =
  '$2b$12$5njQWZeFGesA5xgx/pQE..iVKukVKqUp2iGSjjQ3lJo3BiWpVYbPC'

export class PlatformSettingsService {
  private static guestAccessCache: boolean | undefined

  static getGuestAccess = async () => {
    if (this.guestAccessCache !== undefined) return this.guestAccessCache

    const settings = await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { guestAccessEnabled: false } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )

    this.guestAccessCache = settings.guestAccessEnabled
    return this.guestAccessCache
  }

  static setGuestAccess = async (enabled: boolean) => {
    const settings = await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $set: { guestAccessEnabled: enabled } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )

    this.guestAccessCache = settings.guestAccessEnabled
    return this.guestAccessCache
  }

  static getLiveAccess = async () => {
    const settings = await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { guestAccessEnabled: false, liveEnabled: true } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )

    return {
      enabled: settings.liveEnabled,
      updatedAt: settings.liveUpdatedAt ?? settings.updatedAt,
    }
  }

  static getLiveAccessForAdmin = async () => {
    const settings = await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { guestAccessEnabled: false, liveEnabled: true } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).populate('liveUpdatedBy', 'first_name last_name email')

    const updatedBy = settings.liveUpdatedBy as unknown as null | {
      _id: StringOrObjectId
      first_name?: string
      last_name?: string
      email?: string
    }

    return {
      enabled: settings.liveEnabled,
      updatedAt: settings.liveUpdatedAt ?? settings.updatedAt,
      updatedBy: updatedBy
        ? {
            id: updatedBy._id.toString(),
            name: [updatedBy.first_name, updatedBy.last_name].filter(Boolean).join(' '),
            email: updatedBy.email ?? '',
          }
        : null,
    }
  }

  static setLiveAccess = async (enabled: boolean, updatedBy: StringOrObjectId) => {
    const changedAt = new Date()
    await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      {
        $set: {
          liveEnabled: enabled,
          liveUpdatedBy: updatedBy,
          liveUpdatedAt: changedAt,
        },
        $setOnInsert: { guestAccessEnabled: false },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )

    return this.getLiveAccessForAdmin()
  }

  static getCardDetailsVisibility = async () => {
    const settings = await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      {
        $setOnInsert: {
          showHomeCardDetailsEnabled: true,
          showLibraryCardDetailsEnabled: true,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )

    return {
      homeEnabled: settings.showHomeCardDetailsEnabled !== false,
      libraryEnabled: settings.showLibraryCardDetailsEnabled !== false,
    }
  }

  static setCardDetailsVisibility = async (updates: {
    homeEnabled?: boolean
    libraryEnabled?: boolean
  }) => {
    const changes: Record<string, boolean> = {}
    if (updates.homeEnabled !== undefined) {
      changes.showHomeCardDetailsEnabled = updates.homeEnabled
    }
    if (updates.libraryEnabled !== undefined) {
      changes.showLibraryCardDetailsEnabled = updates.libraryEnabled
    }
    const settings = await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $set: changes },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )

    return {
      homeEnabled: settings.showHomeCardDetailsEnabled !== false,
      libraryEnabled: settings.showLibraryCardDetailsEnabled !== false,
    }
  }

  private static getGiftCardAuthorizationCodeHash = async () => {
    let settings = await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { guestAccessEnabled: false } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).select('+giftCardAuthorizationCodeHash')

    if (!settings.giftCardAuthorizationCodeHash) {
      await PlatformSettingsModel.updateOne(
        {
          _id: settings._id,
          $or: [
            { giftCardAuthorizationCodeHash: { $exists: false } },
            { giftCardAuthorizationCodeHash: null },
          ],
        },
        { $set: { giftCardAuthorizationCodeHash: GIFT_CARD_BOOTSTRAP_CODE_HASH } },
      )
      settings = await PlatformSettingsModel.findById(settings._id)
        .select('+giftCardAuthorizationCodeHash')
        .orFail()
    }

    return settings.giftCardAuthorizationCodeHash as string
  }

  static verifyGiftCardAuthorizationCode = async (code: string) =>
    Password.compare(code, await this.getGiftCardAuthorizationCodeHash())

  static setGiftCardAuthorizationCode = async (newCode: string) => {
    const hash = await Password.encrypt(newCode)
    await PlatformSettingsModel.findOneAndUpdate(
      { key: 'global' },
      {
        $set: { giftCardAuthorizationCodeHash: hash },
        $setOnInsert: { guestAccessEnabled: false },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    )
  }

  static hasGiftCardAuthorizationCode = async () => {
    await this.getGiftCardAuthorizationCodeHash()
    return true
  }
}
