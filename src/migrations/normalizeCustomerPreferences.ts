import { SettingsModel } from '../models/userSettings.model'
import { UserModel } from '../models/users.model'

/**
 * Remove the retired category-interest selections and repair only absent
 * quality defaults. Explicit 480p/720p/1080p user choices are preserved.
 */
export const normalizeCustomerPreferences = async () => {
  const [categories, settingsQuality, userQuality] = await Promise.all([
    SettingsModel.updateMany(
      { interest_categories: { $exists: true, $ne: [] } },
      { $set: { interest_categories: [] } },
    ),
    SettingsModel.updateMany(
      {
        $or: [
          { video_quality: { $exists: false } },
          { video_quality: null },
          { video_quality: '' },
        ],
      },
      { $set: { video_quality: 'automatic' } },
    ),
    UserModel.updateMany(
      {
        role: 'customer',
        $or: [
          { videoQuality: { $exists: false } },
          { videoQuality: null },
          { videoQuality: '' },
        ],
      },
      { $set: { videoQuality: 'automatic' } },
    ),
  ])

  return {
    categoryPreferencesCleared: categories.modifiedCount,
    settingsQualityRepaired: settingsQuality.modifiedCount,
    userQualityRepaired: userQuality.modifiedCount,
  }
}
