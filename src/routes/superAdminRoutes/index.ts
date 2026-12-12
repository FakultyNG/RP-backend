import express from 'express'

import { AdminOnboardingController } from '../../controllers/admins/onboarding.admin'
import { AuthMiddleware } from '../../middlewares/auth'
import { requestValidator } from '../../middlewares/requestValidator'
import { SharedRoutes } from '../SharedRoutes'
import { createAdminORSuperAdminSchema, createClientSchema } from '../../validations/admin'
import { superAdminAdsRouter } from './adsRoute'
import { superAdminClientsRouter } from './clientsRoute'
import { superAdminDashboardRouter } from './dashboardRoute'
import { superAdminEnumsRouter } from './enumsRoute'
import { superAdminFeaturedRouter } from './featuredRoute'
import { superAdminGiftCardRouter } from './giftCardRoutes'
import { superAdminLivesRouter } from './livesRoute'
import { superAdminMediaRouter } from './mediaRoute'
import { superAdminPayoutsRouter } from './payoutRoute'
import { superAdminSubscriptionRouter } from './subscriptionRoute'
import { superAdminSuggestionsRouter } from './suggestionsRoute'
import { superAdminUpcomingRouter } from './upcomingRoute'
import { superAdminUploadsRouter } from './uploadRoute'
import { superAdminUsersRouter } from './userRouter'
import { Multer } from '../../utils/Multer'
import { OnboardingController } from '../../controllers/customers/onboarding.customer'
import { superAdminNotificationRouter } from './notificationRoute'
import { superAdminBulkDeleteRouter } from './bulkDeleteRoute'
import { superAdminPlatformSettingsRouter } from './platformSettingsRoute'
import { superAdminTopTenRouter } from './topTenRoute'
import { superAdminRevenueRouter } from './revenueRoute'
import { superAdminContentOwnerReportsRouter } from './contentOwnerReportsRoute'

export const superAdminRouter = express.Router()

superAdminRouter.post('/auth/login', AdminOnboardingController.adminSignIn)
superAdminRouter.use(AuthMiddleware.authenticateRequest('superadmin-auth'))

// This should be reviewed for legal reason
superAdminRouter.post('/client-redirect/login', AdminOnboardingController.adminClientSignInForce)

new SharedRoutes(superAdminRouter)
  .lives('Admin')
  .fetchSubtitles()
  .profile('superadmin-auth')
  .paymentActions()
  .paymentHistory({ caller: 'Admin' })
  .contents()
  .enums()
  .vidUpload()

superAdminRouter.use('/clients', superAdminClientsRouter)
superAdminRouter.use('/enums', superAdminEnumsRouter)
superAdminRouter.use('/media', superAdminMediaRouter)
superAdminRouter.use('/lives', superAdminLivesRouter)
superAdminRouter.use('/upcoming', superAdminUpcomingRouter)
superAdminRouter.use('/giftcard', superAdminGiftCardRouter)
superAdminRouter.use('/payouts', superAdminPayoutsRouter)
superAdminRouter.use('/suggestions', superAdminSuggestionsRouter)
superAdminRouter.use('/subscription', superAdminSubscriptionRouter)
superAdminRouter.use('/featured', superAdminFeaturedRouter)
superAdminRouter.use('/uploads', superAdminUploadsRouter)
superAdminRouter.use('/user', superAdminUsersRouter)
superAdminRouter.use('/dashboard', superAdminDashboardRouter)
superAdminRouter.use('/ads', superAdminAdsRouter)
superAdminRouter.use('/notifications', superAdminNotificationRouter)
superAdminRouter.use('/bulk-delete', superAdminBulkDeleteRouter)
superAdminRouter.use('/platform-settings', superAdminPlatformSettingsRouter)
superAdminRouter.use('/top-10', superAdminTopTenRouter)
superAdminRouter.use('/revenue', superAdminRevenueRouter)
superAdminRouter.use('/content-owner-reports', superAdminContentOwnerReportsRouter)

superAdminRouter.post(
  '/create-super-admin',
  Multer.uploadSingleImage,
  requestValidator(createAdminORSuperAdminSchema),
  OnboardingController.createAdminORSuperAdmin('superadmin'),
)

superAdminRouter.post(
  '/create-admin',
  Multer.uploadSingleImage,
  requestValidator(createAdminORSuperAdminSchema),
  OnboardingController.createAdminORSuperAdmin('admin'),
)

superAdminRouter.post(
  '/create-clients',
  Multer.uploadSingleImage,
  requestValidator(createClientSchema),
  OnboardingController.clientsSignup,
)
