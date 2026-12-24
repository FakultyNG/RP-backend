import { Router } from 'express'

import { OnboardingController } from '../../controllers/customers/onboarding.customer'
import { CustomerPaymentController } from '../../controllers/customers/payment.customer'
import { CustomerProfileController } from '../../controllers/customers/profile.customer'

import { AuthMiddleware } from '../../middlewares/auth'

import { router as LivesRouter } from './../customerRoutes/livesRouter'
import { router as MediaRouter } from './../customerRoutes/mediaRouter'
import { router as RatingsRouter } from './../customerRoutes/ratingsRouter'
import { router as SocialsRouter } from './socialsRouter'
import { router as SettingsRouter } from './../customerRoutes/settingRouter'
import { router as UpcomingRouter } from './../customerRoutes/upcomingRouter'
import { router as LivestreamRouter } from './../customerRoutes/livestreamRouter'
import { router as SubscriptionRuuter } from './../customerRoutes/subscriptionRouter'
import { router as GeneralRouter } from './../customerRoutes/generalRouter'
import { router as PasswordResetRouter } from './../customerRoutes/passwordResetRouter'
import { router as ProfileRouter } from './../customerRoutes/profileRouter'
import { router as EnumsRouter } from './../customerRoutes/enumsRouter'
import { router as WatchedRouter } from './watchedRouter'
import { router as AdsRouter } from './addsRouter'
import { router as PushNotificationRouter } from './pushNotificationRouter'
import { RecentSearchRouter } from './recentSearchRouter'
import { VODWaitlistRouter } from './VODWaitlistRouter'

import { SharedRoutes } from '../SharedRoutes'
import { requestValidator } from '../../middlewares/requestValidator'
import { anonymousContentAnalyticsSchema, contentAnalyticsSchema, createCustomerSchema, viewContentSchema } from '../../validations/customers'
import { SharedController } from '../../controllers/common/shared.controller'
import { Multer } from '../../utils/Multer'
import { notificationRouter } from './notificationRouter'
import { CustomerAnalyticsController } from '../../controllers/customers/analytics.customer'
import { PlatformSettingsController } from '../../controllers/common/platformSettings.controller'

export const customerRouter = Router()

// onboarding
customerRouter.post(
  '/signup',
  Multer.uploadSingleImage,
  requestValidator(createCustomerSchema),
  OnboardingController.customerSignup,
)

customerRouter.post('/general-signin', OnboardingController.signIn)
customerRouter.post('/apple-signin', OnboardingController.appleSignIn)
customerRouter.post('/google-signin', OnboardingController.googleSignIn)
customerRouter.get('/verification/get-token', OnboardingController.getVerificationToken)
customerRouter.post('/signup/verifyaccount', OnboardingController.verifyAccount)
customerRouter.use('/general', GeneralRouter)
customerRouter.use('/pass-reset', PasswordResetRouter)
customerRouter.get('/pin-reset/:email', OnboardingController.resetPin)


customerRouter.use('/ads', AdsRouter)
// Subtitle metadata is required for free guest playback too. The referenced
// caption files are read-only public media, so expose this before customer
// authentication instead of silently removing captions for guest sessions.
new SharedRoutes(customerRouter).fetchSubtitles()
customerRouter.post(
  '/analytics/events/anonymous',
  requestValidator(anonymousContentAnalyticsSchema),
  CustomerAnalyticsController.ingestAnonymous,
)
customerRouter.use(AuthMiddleware.authenticateRequest('customer-auth'))

customerRouter.post(
  '/analytics/events',
  requestValidator(contentAnalyticsSchema),
  CustomerAnalyticsController.ingest,
)

customerRouter.post(
  '/view/content',
  requestValidator(viewContentSchema),
  SharedController.viewContent,
)

new SharedRoutes(customerRouter)
  .profile('customer-auth')
  .paymentActions()
  .paymentHistory({ caller: 'Others' })
  .contents()
  .enums('homepage')

customerRouter.use('/profile', ProfileRouter)
customerRouter.use('/upcoming', UpcomingRouter)
customerRouter.use('/settings', SettingsRouter)
customerRouter.use('/ratings', RatingsRouter)
customerRouter.use('/socials', SocialsRouter)
customerRouter.use('/media', MediaRouter)
customerRouter.use('/enums', EnumsRouter)
customerRouter.use('/live/events', PlatformSettingsController.requireLiveAccess, LivesRouter)
customerRouter.use('/livestream', PlatformSettingsController.requireLiveAccess, LivestreamRouter)
customerRouter.use('/subscription', SubscriptionRuuter)
customerRouter.use('/notification', PushNotificationRouter)
// customerRouter.use('/notifications', NotificationsRouter)
customerRouter.use('/recent-search', RecentSearchRouter)
customerRouter.use('/watched', WatchedRouter)
customerRouter.use('/vod-waitlist', VODWaitlistRouter)
customerRouter.use('/notifications', notificationRouter)

customerRouter.get('/giftcard/redeem', CustomerPaymentController.redeemGiftCard)
customerRouter.get('/banner/contents', SharedController.bannerContents)
customerRouter.post('/signup/createpin', OnboardingController.createPin)
customerRouter.post('/suggestion/create', CustomerProfileController.createSuggestion)
