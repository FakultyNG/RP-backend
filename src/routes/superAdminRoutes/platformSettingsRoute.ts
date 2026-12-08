import { Router } from 'express'
import Joi from 'joi'
import { PlatformSettingsController } from '../../controllers/common/platformSettings.controller'
import { requestValidator } from '../../middlewares/requestValidator'
import { Multer } from '../../utils/Multer'

export const superAdminPlatformSettingsRouter = Router()

superAdminPlatformSettingsRouter
  .route('/guest-access')
  .get(PlatformSettingsController.getGuestAccess)
  .put(
    requestValidator({
      body: Joi.object({
        homeEnabled: Joi.boolean(),
        libraryEnabled: Joi.boolean(),
      }).or('homeEnabled', 'libraryEnabled'),
    }),
    PlatformSettingsController.setGuestAccess,
  )

superAdminPlatformSettingsRouter
  .route('/live-access')
  .get(PlatformSettingsController.getLiveAccessForAdmin)
  .put(
    requestValidator({ body: Joi.object({ enabled: Joi.boolean().required() }) }),
    PlatformSettingsController.setLiveAccess,
  )

superAdminPlatformSettingsRouter
  .route('/card-details')
  .get(PlatformSettingsController.getCardDetailsVisibility)
  .put(
    requestValidator({ body: Joi.object({ enabled: Joi.boolean().required() }) }),
    PlatformSettingsController.setCardDetailsVisibility,
  )

superAdminPlatformSettingsRouter
  .route('/splash-sound')
  .get(PlatformSettingsController.getSplashSound)
  .put(
    requestValidator({ body: Joi.object({ enabled: Joi.boolean().required() }) }),
    PlatformSettingsController.setSplashSoundEnabled,
  )
  .post(Multer.uploadSingleNotificationSound, PlatformSettingsController.updateSplashSound)
  .delete(PlatformSettingsController.restoreBundledSplashSound)
