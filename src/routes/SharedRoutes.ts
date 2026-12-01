import { Router } from 'express'
import { PaymentHistoryCaller, SharedController } from '../controllers/common/shared.controller'
import { Multer } from '../utils/Multer'
import { requestValidator } from '../middlewares/requestValidator'

import {
  authorizePaymentSchema,
  createStorePurchaseIntentSchema,
  initiatePaymentSchema,
  updateUserProfileSchema,
  verifyStorePurchaseSchema,
} from '../validations/common'

import { AuthHeaderKey } from '../middlewares/auth'
import { ClientLiveStreamController } from '../controllers/clients/livestream.clients'
import { AdminEnumController } from '../controllers/admins/enums.admin'
import { AdminFeaturedController } from '../controllers/admins/featured.admin'
import { AdminUploadController } from '../controllers/admins/uploads.admin'

export class SharedRoutes {
  private _router: Router

  constructor(parentRouter: Router) {
    this._router = Router()
    parentRouter.use('/shared', this._router)
  }

  protected vods() {
    const vodsRouter = Router()

    vodsRouter.get('/suggestions', SharedController.randomSuggestions)
    vodsRouter.get('/personalized', SharedController.getPersonalizedVods)
    vodsRouter.get('/related/:vodId', SharedController.getRelatedVods)
    vodsRouter.get('/top-10', SharedController.fetchTopTen)
    vodsRouter.get('/category/:catId', SharedController.fetchVidsForCategory)
    vodsRouter.get('/similar-by-cast/:castId', SharedController.getSimilarByCastId)
    vodsRouter.get('/seasons/:vidId', AdminUploadController.fetchSeasonsAndEpisodes)
    vodsRouter.get('/similar-by-genre/:genreId', SharedController.getSimilarByGenreId)
    vodsRouter.get('/video-source/:videoId/:type', SharedController.fetchVideoSource)
    vodsRouter.get('/download-source/:videoUploadId', SharedController.fetchDownloadSource)

    vodsRouter.get('/vod-meta/:vodId', SharedController.getVodMetaBy)
    vodsRouter.get('/details/:vodId', SharedController.getVodDetailsById)
    vodsRouter.get('/default-library', SharedController.getAllVods)

    vodsRouter.get(
      '/categ-and-genre/:genreId/:catId',
      SharedController.getByCategoryIdAndAndGenreId,
    )

    this._router.use('/vods', vodsRouter)
  }

  vidUpload() {
    const router = Router()
    router.get('/isready/:id', AdminUploadController.checkVideoUploadTranscodedStatus)
    this._router.use('/vid-upload', router)
    return this
  }

  contents() {
    this.vods()
    this._router.get('/featured/contents/search/:text', AdminFeaturedController.searchContents)
    return this
  }

  enums(categoryScope: 'all' | 'homepage' | 'live' = 'all') {
    this._router.get('/get-categories', AdminEnumController.getCategories(categoryScope))
    this._router.get('/get-genres', AdminEnumController.getGenres)
    this._router.get('/get-casts', AdminEnumController.getCasts)
    this._router.get('/casts/:castId', AdminEnumController.getCastById)
    return this
  }

  lives(caller: 'Admin' | 'Client') {
    const livesRouter = Router()

    livesRouter.post(
      '/create',
      Multer.createLiveConfig,
      SharedController.createLive({ isAdmin: caller === 'Admin' }),
    )

    livesRouter.put(
      '/update-media/:liveId',
      Multer.createLiveConfig,
      SharedController.updateLiveMedia,
    )

    livesRouter.put('/update-active/:liveId', SharedController.updateLiveActiveStatus)
    livesRouter.get('/estimate', ClientLiveStreamController.calculateEventCharges)
    livesRouter.delete('/delete/:liveId', SharedController.deleteLiveById)
    this._router.use('/lives', livesRouter)
    return this
  }

  paymentHistory(callerConfig: PaymentHistoryCaller) {
    this._router.get('/payment-history', SharedController.paymentHistory(callerConfig))
    this._router.get('/wallet', SharedController.fetchWallet)
    this._router.put('/should-store/:paymentId', SharedController.setPaymentShouldStoreDetails)
    this._router.get('/payment-details', SharedController.fetchPaymentDetails)
    this._router.get('/content-costs', SharedController.checkContentCosts)
    this._router.get('/store-products/:videoId', SharedController.getStoreProducts)
    this._router.post(
      '/store-purchases/intents',
      requestValidator(createStorePurchaseIntentSchema),
      SharedController.createStorePurchaseIntent,
    )
    this._router.post(
      '/store-purchases/verify',
      requestValidator(verifyStorePurchaseSchema),
      SharedController.verifyStorePurchase,
    )

    this._router.get(
      '/check-content-payment/:contentType/:contentId',
      SharedController.checkHasPaidForContent,
    )

    return this
  }

  paymentActions() {
    this._router.post(
      '/initiate-payment',
      requestValidator(initiatePaymentSchema),
      SharedController.startPayment,
    )

    this._router.post(
      '/authorize-payment',
      requestValidator(authorizePaymentSchema),
      SharedController.authorizePayment,
    )
    return this
  }

  fetchSubtitles() {
    this._router.route('/subtitles/fetch/:parentId/:type').get(SharedController.getSubtitles)
    return this
  }

  profile(authType: AuthHeaderKey) {
    this._router.put(
      '/user-profile/update/:userId',
      Multer.uploadSingleImage,
      requestValidator(updateUserProfileSchema),
      SharedController.updateProfile(authType),
    )

    return this
  }
}
