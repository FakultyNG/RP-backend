import env from '../../env'
import { ContestantsModel } from '../../models/contestants.model'
import { DonateModel } from '../../models/donate.model'
import { LiveModel } from '../../models/lives.model'
import { PaymentDetailModel } from '../../models/paymentDetails.model'

import {
  PaymentDocument,
  PaymentModel,
  PaymentSchema,
  PaymentUseCase,
} from '../../models/payments.model'

import { UserModel } from '../../models/users.model'
import { VideoModel } from '../../models/videos.model'
import { VoteInfoModel } from '../../models/voteInfo.model'
import { VoteModel } from '../../models/votes.model'
import { WalletDocument, WalletModel } from '../../models/wallet.model'
import Paystack from '../../paymentIntegration/paystack'
import { PaymentDetailRepo } from '../../repositories/PaymentDetailRepo'
import { PaymentRepo } from '../../repositories/PaymentRepo'
import { WalletRepo } from '../../repositories/WalletRepo'
import { LoggedInUser, StringOrObjectId } from '../../types'
import { CalcUtils } from '../../utils/Calc'
import { getWalletCurrencyKey, ValidCurrency } from '../../utils/currency'
import { addDays, addHours, setToStartOfDay } from '../../utils/date'
import { denyGuestUser } from '../../utils/denyGuestUser'
import { MaybeSession, withMongoDBSession } from '../../utils/mongoDbSessionRunner'
import { OperationalError } from '../../utils/OperationalError'
import { ExpressRequestQuery, QueryParamsFeatures } from '../../utils/QueryParamsFeatures'
import { toObjectId } from '../../repositories/VideoRepo'
import { Flutterwave } from '../../paymentIntegration/flutterwave'
import { WavePayment } from '../../paymentIntegration/wave'
import { StorePurchaseService } from './StorePurchaseService'
import { StorePurchaseModel } from '../../models/storePurchase.model'
import { SeasonModel } from '../../models/seasons.model'

type PaystackTransaction = Awaited<ReturnType<typeof Paystack.verifyPayment>>
type PaymentStatus = PaymentSchema['status']
type PaymentMethod = PaymentSchema['method']
type UserRole = LoggedInUser['role']

/**Includes dynamic Parameters depending on payment useCase */
interface InitiatePaymentInput {
  amount: number
  currency: ValidCurrency
  currentUser: LoggedInUser
  useCase: PaymentUseCase
  method: PaymentMethod
  isMobile: boolean

  fullName?: string
  email?: string
  liveId?: string
  videoId?: string
  voteInfoId?: string
  contestantId?: string
}

interface AuthorizePaymentInput {
  currentUser: LoggedInUser
  amount: number
  paymentDetailsId: string
}

interface PostPaymentActionsInput {
  transaction: PaystackTransaction
  payment: PaymentDocument
  session: MaybeSession
}

interface AssingLivePaymentUserIdInput {
  currentUserRole: UserRole
  email?: string
  useCase: Extract<PaymentUseCase, 'live schedule' | 'live schedule ext'>
  payment: PaymentDocument
}

interface RegisterWithLiveByLiveIdInput {
  liveId?: string
  payment: PaymentDocument
  session: MaybeSession
  useCase: Extract<PaymentUseCase, 'live schedule ext'>
}

interface PrePaymentOperationsInput
  extends Pick<
    InitiatePaymentInput,
    'contestantId' | 'voteInfoId' | 'useCase' | 'email' | 'liveId'
  > {
  currentUserRole: LoggedInUser['role']
  currentUserId: StringOrObjectId
  payment: PaymentDocument
  session: MaybeSession
}

interface HandleGatewayPaymentInput
  extends Pick<InitiatePaymentInput, 'contestantId' | 'voteInfoId' | 'liveId' | 'isMobile'> {
  currentUser: LoggedInUser
  payment: PaymentDocument
  session: MaybeSession
}

interface HandleWalletPaymentInput {
  session: MaybeSession
  payment: PaymentDocument
  currentUser: LoggedInUser
  liveId: InitiatePaymentInput['liveId']
  videoId: InitiatePaymentInput['videoId']
}

interface CheckHasValidContentPaymentInput {
  contentId: string
  contentType: string
  currentUserId: StringOrObjectId
}

type ProcessVoteInput = Pick<InitiatePaymentInput, 'voteInfoId' | 'contestantId'> &
  Pick<PrePaymentOperationsInput, 'currentUserId' | 'payment' | 'session'>

type PostPaymentUsecaseHandlerInput = Pick<PostPaymentActionsInput, 'session' | 'payment'>

type GetStatusFromTransaction = (t: PaystackTransaction['status']) => PaymentStatus

export class PaymentService {
  protected static _fetchVotePredicateDocumentsWithSharedLiveId = async ({
    voteInfoId,
    contestantId,
  }: Required<Pick<InitiatePaymentInput, 'voteInfoId' | 'contestantId'>>) => {
    const [voteInfoResult, contestantResult] = await Promise.allSettled([
      VoteInfoModel.findById(voteInfoId),
      ContestantsModel.findById(contestantId),
    ])

    if (voteInfoResult.status === 'rejected') {
      throw voteInfoResult.reason
    }

    if (contestantResult.status === 'rejected') {
      throw contestantResult.reason
    }

    const voteInfoDocument = voteInfoResult.value
    const contestantDocument = contestantResult.value

    if (voteInfoDocument == null) {
      throw new OperationalError('invalid voteinfoId', 404)
    }

    if (contestantDocument == null) {
      throw new OperationalError('invalid contestantId', 404)
    }

    if (contestantDocument.liveId.toString() !== voteInfoDocument.liveId.toString()) {
      throw new OperationalError('live Id mismatch', 403)
    }

    return { contestantDocument, voteInfoDocument }
  }

  protected static _registerVote = async ({
    voteInfoId,
    contestantId,
    session,
    payment,
    currentUserId,
  }: ProcessVoteInput) => {
    if (voteInfoId == null || contestantId == null) {
      throw new OperationalError('voteinfoId and contestantId are required', 400)
    }

    const { voteInfoDocument } = await this._fetchVotePredicateDocumentsWithSharedLiveId({
      voteInfoId,
      contestantId,
    })

    if (payment.amount < voteInfoDocument.price) {
      throw new OperationalError('Insfficient payment amount for this vote', 400)
    }

    if (payment.amount % voteInfoDocument.price !== 0) {
      throw new OperationalError('Could not infer quantity of votes', 400)
    }

    await new VoteModel({
      contestantId,
      liveId: voteInfoDocument.liveId,
      voterId: currentUserId,
      paymentId: payment._id,
      quantity: payment.amount / voteInfoDocument.price,
    }).save({ session })
  }

  protected static _preGatewayPaymentOperations = async ({
    currentUserRole,
    currentUserId,
    liveId,
    voteInfoId,
    contestantId,
    email,
    useCase,
    payment,
    session,
  }: PrePaymentOperationsInput) => {
    switch (useCase) {
      case 'live schedule':
        await this.setLiveClientAsPaymentUser({
          currentUserRole: currentUserRole,
          email,
          useCase,
          payment,
        })
        break

      case 'live schedule ext':
        await this.setLiveClientAsPaymentUser({
          currentUserRole,
          email,
          useCase,
          payment,
        })

        await this._registerPaymentExtentions({
          useCase,
          session,
          payment,
          liveId,
        })
        break

      case 'donate':
        await new DonateModel({
          liveId,
          customerId: currentUserId,
          paymentId: payment._id,
        }).save({ session })
        break

      case 'vote':
        await this._registerVote({
          currentUserId,
          payment,
          session,
          contestantId,
          voteInfoId,
        })
        break

      // handled by postOperations
      case 'topup':
        break

      // currently suspended feature
      case 'subscription':
        break
      default:
        throw new OperationalError('unkown use case detected', 403)
    }
  }

  protected static _postPaymentOperationsOnSuccess = async (params: PostPaymentActionsInput) => {
    this._registerPaymentCardDetails(params)

    switch (params.payment.useCase) {
      case 'topup':
        await this._topUpWallet(params)
        break

      case 'live schedule ext':
        await this._extendLive(params)
        break

      case 'donate':
        await this._topUpClientsWallet(params)
        break

      case 'vote':
        await this._updateVote(params)
        break

      // status already updated by the caller
      case 'live schedule':
        break

      case 'subscription':
        break

      default:
        break
    }
  }

  protected static _updateVote = async ({ session, payment }: PostPaymentUsecaseHandlerInput) => {
    const vote = await VoteModel.findOneAndUpdate(
      { paymentId: payment._id },
      { $set: { isDone: true } },
      { session },
    )

    if (vote == null) {
      throw new OperationalError('vote not found for payment: ' + payment._id, 404)
    }
  }

  // TODO: Remake to Flutterwave Model
  protected static _registerPaymentCardDetails = async ({
    transaction,
    payment,
    session,
  }: PostPaymentActionsInput) => {
    if (
      payment.status !== 'success' ||
      transaction.channel !== 'card' ||
      payment.storeDetails === false
    ) {
      return
    }

    try {
      await new PaymentDetailModel({
        userId: payment.userId,
        paymentId: payment._id,
        authorization_code: transaction.authorization.authorization_code,
        last4: transaction.authorization.last4,
        exp_month: transaction.authorization.exp_month,
        exp_year: transaction.authorization.exp_year,
        brand: transaction.authorization.brand,
        reusable: transaction.authorization.reusable,
      }).save({ session })
    } catch (e: any) {
      console.error('_registerPaymentCardDetails error:', e.message || e)
    }
  }

  protected static _convertPaystactTranxStatusToPaymentStatus: GetStatusFromTransaction =
    status => {
      if (status === 'success') {
        return 'success'
      }

      if (status === 'reversed') {
        return 'reversed'
      }

      if (status === 'abandoned') {
        return 'abandoned'
      }

      if (status === 'processing' || status === 'pending' || status === 'queued') {
        console.error('Paystack is triggering webhooks for pending transactions. Status', status)
        return 'pending'
      }

      return 'failed'
    }

  protected static _topUpWallet = async ({ payment, session }: PostPaymentUsecaseHandlerInput) => {
    await WalletRepo.updateBalance({
      session,
      currency: payment.currency,
      topUpAmount: payment.amount,
      userId: payment.userId,
    })
  }

  protected static _settleLiveSchedulePayment = async ({
    payment,
    session,
  }: PostPaymentUsecaseHandlerInput) => {
    const liveDocument = await LiveModel.findByIdAndUpdate(
      payment.liveId,
      {
        $set: { payment_id: payment._id },
      },
      { session },
    )

    if (liveDocument == null) {
      throw new OperationalError('Invalid live Id for payment: ' + payment._id, 404)
    }

    if (liveDocument.payment_id) {
      throw new OperationalError('Duplicate Live Schedule payment. paymentId: ' + payment._id, 400)
    }
  }

  protected static _extendLive = async ({ session, payment }: PostPaymentUsecaseHandlerInput) => {
    const live = await LiveModel.findOne({ paymentExtentions: payment._id })

    if (live == null) {
      throw new OperationalError('Could not retrive live for paymentId: ' + payment._id, 400)
    }

    const extendedHours = CalcUtils.liveExtentionFromChargeAndCurrency(
      payment.amount,
      payment.currency,
    )

    addHours(live.expiry, extendedHours)
    await live.save({ session })
  }

  protected static _topUpClientsWallet = async ({
    session,
    payment,
  }: PostPaymentUsecaseHandlerInput) => {
    const donationDocument = await DonateModel.findOne({ paymentId: payment._id })

    if (donationDocument == null) {
      throw new OperationalError('Could not retrive donation document', 400)
    }

    const liveDocument = await LiveModel.findById(donationDocument.liveId)

    if (liveDocument == null) {
      throw new OperationalError('Could not retrive live document', 400)
    }

    await WalletRepo.updateBalance({
      session,
      currency: payment.currency,
      topUpAmount: payment.amount,
      userId: liveDocument.client_id,
    })
  }

  protected static _processPaystackPaymentByReferenceSession = async (
    reference: string,
    session: MaybeSession,
  ) => {
    const transaction = await Paystack.verifyPayment(reference)

    const payment = await PaymentRepo.updatePaymentStatus({
      paymentId: reference,
      session,
      status: this._convertPaystactTranxStatusToPaymentStatus(transaction.status),
    })

    if (payment === null) {
      throw new OperationalError(`Could not find payment for ref: ${reference}`, 400)
    }

    switch (payment.status) {
      case 'success':
        await this._postPaymentOperationsOnSuccess({
          session,
          transaction,
          payment,
        })
        break
      default:
        throw new OperationalError(
          'Unsuccessfull payment recieved on webhook. Id: ' + payment._id,
          400,
        )
    }
  }

  // TODO: Handle For Flutter
  protected static _processFLWPaymentByReferenceSession = async (
    reference: string,
    session: MaybeSession,
  ) => {
    const transaction = await Flutterwave.verifyPaymentByReference(reference)

    if (transaction == null) {
      throw new OperationalError('FLw Could not find tx-ref ' + reference, 404)
    }

    const payment = await PaymentRepo.updatePaymentStatus({
      paymentId: reference,
      session,
      status: transaction.status === 'successful' ? 'success' : 'failed',
    })

    if (payment === null) {
      throw new OperationalError(`Could not find payment for ref: ${reference}`, 400)
    }

    // REDO to FLW SPECS
    //this._registerPaymentCardDetails(params)

    const params = {
      payment,
      session,
    }

    switch (payment.useCase) {
      case 'topup':
        await this._topUpWallet(params)
        break

      case 'live schedule ext':
        await this._extendLive(params)
        break

      case 'donate':
        await this._topUpClientsWallet(params)
        break

      case 'vote':
        await this._updateVote(params)
        break

      case 'live schedule':
        try {
          await this._settleLiveSchedulePayment(params)
        } catch (e) {
          await this._topUpWallet(params) // refund
          throw e
        }
        break

      case 'subscription':
      default:
        throw new OperationalError(`Unkown payment use case ${payment.useCase}`, 400)
    }

    payment.isUsed = true
    await payment.save({ session })
  }

  static processPaystackPaymentByReference = async (reference: string) => {
    try {
      await withMongoDBSession(this._processPaystackPaymentByReferenceSession, reference)
    } catch (e: any) {
      console.error('PaymentService._processPaystackPaymentByReference error', e.message || e)
    }
  }

  static processFLWPaymentByReference = async (reference: string) => {
    try {
      await withMongoDBSession(this._processFLWPaymentByReferenceSession, reference)
    } catch (e: any) {
      console.error('PaymentService._processPaystackPaymentByReference error', e.message || e)
    }
  }

  protected static _isAdminRole = (role: UserRole) => {
    const adminRoles: UserRole[] = ['admin', 'superadmin']
    return adminRoles.includes(role)
  }

  protected static _isClientRole = (role: UserRole) => {
    const clientRoles: UserRole[] = ['channel', 'event', 'podcast', 'tvshow']
    return clientRoles.includes(role)
  }

  protected static setLiveClientAsPaymentUser = async ({
    currentUserRole,
    email,
    payment,
  }: AssingLivePaymentUserIdInput) => {
    if (!email) {
      throw new OperationalError('Email is required for a live payment', 400)
    }

    if (!this._isAdminRole(currentUserRole) && !this._isClientRole(currentUserRole)) {
      throw new OperationalError('only an admin or a client can perform this operation', 403)
    }

    const client = await UserModel.findOne({ email })

    if (client == null) {
      throw new OperationalError('Email is not associated with any user', 404)
    }

    if (!this._isClientRole(client.role)) {
      throw new OperationalError('email must be associated with a client', 403)
    }

    // override initiating userId
    payment.userId = client._id
  }

  static initiatePayment = async (params: InitiatePaymentInput) => {
    return await withMongoDBSession(this._initiatePaymentTransaction, params)
  }

  protected static _registerPaymentExtentions = async ({
    liveId,
    payment,
    session,
    useCase,
  }: RegisterWithLiveByLiveIdInput) => {
    if (liveId == null) {
      throw new OperationalError(`liveId is required for  ${useCase} payment`, 400)
    }

    const live = await LiveModel.findByIdAndUpdate(
      liveId,
      {
        $addToSet: { paymentExtentions: payment._id },
      },
      { session },
    )

    if (live == null) {
      throw new OperationalError('invalid live id', 404)
    }
  }

  protected static _handleGatewayPayment = async ({
    currentUser,
    payment,
    session,
    liveId,
    contestantId,
    voteInfoId,
    isMobile,
  }: HandleGatewayPaymentInput) => {
    await this._preGatewayPaymentOperations({
      session,
      email: payment.email,
      liveId,
      voteInfoId,
      contestantId,
      currentUserRole: currentUser.role,
      currentUserId: currentUser._id,
      payment,
      useCase: payment.useCase,
    })

    const mobileResponse: Record<string, any> = {
      paymentId: payment._id,
    }

    if (payment.method === 'wave') {
      if (!currentUser.country_code || !currentUser.mobile) {
        throw new OperationalError('A phone number is required for Wave payments', 400)
      }

      const redirectUrl = await WavePayment.accept({
        amount: payment.amount,
        paymentReference: payment._id.toString(),
        phoneNumber: currentUser.country_code + currentUser.mobile,
      })

      if (redirectUrl == null) {
        throw new OperationalError('No redirect URL from wave', 400)
      }

      return Object.assign(mobileResponse, { redirectUrl })
    }

    if (isMobile) {
      return mobileResponse
    }

    // from web browser and the payment method is flutterwave
    const initPaymentResponse = await Flutterwave.initializePayment({
      email: payment.email,
      currency: payment.currency,
      amount: payment.amount,
      fullname: currentUser.first_name + ' ' + currentUser.last_name,
      transactionReference: payment._id.toString(),
    })

    return Object.assign(initPaymentResponse, mobileResponse)
  }

  protected static _getVideoById = async (videoId: string | undefined) => {
    if (videoId == null) {
      throw new OperationalError('videoId is required', 400)
    }

    const video = await VideoModel.findById(videoId)

    if (video == null) {
      throw new OperationalError('video not found', 404)
    }

    return video
  }

  protected static _validateWatchPremiumVOD = async (
    payment: PaymentDocument,
    videoId?: string,
  ) => {
    const expectedAmount = payment.currency === 'USD' ? env.PREMIUM_MOVIE_PRICE_USD : null

    if (expectedAmount == null || payment.amount !== expectedAmount) {
      throw new OperationalError('payment amount does not match premium content cost', 403)
    }

    const video = await this._getVideoById(videoId)

    if (video.vidClass !== 'premium') {
      throw new OperationalError('this is not a premium content', 403)
    }
  }

  protected static _validateWatchExclusiveLive = async (
    payment: PaymentDocument,
    liveId?: string,
  ) => {
    if (liveId == null) {
      throw new OperationalError('liveId is required', 400)
    }

    const live = await LiveModel.findById(liveId)

    if (live == null) {
      throw new OperationalError('invalid liveId', 404)
    }

    if (live.amount == null || live.currency == null) {
      throw new OperationalError('currency and amount are expected on exclusive contents', 403)
    }

    if (payment.currency !== live.currency) {
      throw new OperationalError('currency mismatch for payment and content', 403)
    }

    if (payment.amount !== live.amount) {
      throw new OperationalError('invalid payment amount. Expected ' + live.amount, 403)
    }

    return live
  }

  protected static _handleWalletPayment = async ({
    session,
    payment,
    currentUser,
    liveId,
    videoId,
  }: HandleWalletPaymentInput) => {
    let exclusiveLiveClientId: StringOrObjectId | null = null

    switch (payment.useCase) {
      case 'live schedule':
        const liveDocument = await LiveModel.findById(liveId).session(session ?? null)

        if (liveDocument == null) {
          throw new OperationalError('Invalid Live ID', 404)
        }

        if (liveDocument.payment_id) {
          throw new OperationalError('Already Paid for', 403)
        }

        break

      case 'live-watch-exclusive':
        const live = await this._validateWatchExclusiveLive(payment, liveId)
        exclusiveLiveClientId = live.client_id
        break

      case 'video-watch-premium':
        await this._validateWatchPremiumVOD(payment, videoId)
        break

      default:
        throw new OperationalError('unsupported wallet payment', 400)
    }

    // Debit atomically only when the selected balance can cover the full amount.
    const customerWallet = await WalletRepo.debitBalance({
      userId: currentUser._id,
      amount: payment.amount,
      currency: payment.currency,
      session,
    })

    if (customerWallet == null) {
      throw new OperationalError('insufficient funds', 403)
    }

    if (payment.useCase === 'live schedule') {
      const scheduledLive = await LiveModel.findOneAndUpdate(
        { _id: liveId, payment_id: { $exists: false } },
        { $set: { payment_id: payment._id } },
        { session },
      )
      if (scheduledLive == null) {
        throw new OperationalError('Already Paid for', 403)
      }
    }

    if (exclusiveLiveClientId != null) {
      await WalletRepo.updateBalance({
        userId: exclusiveLiveClientId,
        topUpAmount: payment.amount,
        currency: payment.currency,
        session,
      })
    }

    payment.status = 'success'
    payment.isUsed = true
    await payment.save({ session })
  }

  protected static _initiatePaymentTransaction = async (
    {
      currency,
      currentUser,
      email,
      amount,
      useCase,
      fullName,
      liveId,
      videoId,
      voteInfoId,
      contestantId,
      method,
      isMobile,
    }: InitiatePaymentInput,
    session: MaybeSession,
  ) => {
    denyGuestUser(currentUser)

    const isContentPurchase =
      useCase === 'video-watch-premium' ||
      useCase === 'live-watch-exclusive'

    if (isContentPurchase && method !== 'wallet') {
      throw new OperationalError('paid content must be purchased with the Reeplay wallet', 400)
    }

    const status = 'pending'

    fullName = fullName ?? `${currentUser.first_name} ${currentUser.last_name}`
    email = email?.toLowerCase() ?? currentUser.email

    const payment = await new PaymentModel({
      userId: currentUser._id,
      currency,
      fullName,
      email,
      amount,
      method,
      status,
      useCase,
      liveId,
      videoId,
    }).save({ session })

    if (payment.method === 'wallet') {
      await this._handleWalletPayment({
        session,
        currentUser,
        liveId,
        videoId,
        payment,
      })
      return
    }

    const response = await this._handleGatewayPayment({
      currentUser,
      payment,
      session,
      liveId,
      contestantId,
      voteInfoId,
      isMobile,
    })

    return response
  }

  static getHistory = async (userId: string, query: ExpressRequestQuery) => {
    const { skip, limit } = QueryParamsFeatures.paginagteParams(query)
    const NO_MATCH = 'NO MATCH'

    const payments = await PaymentModel.aggregate([
      {
        $match: {
          userId: toObjectId(userId),
        },
      },

      // Fetch enough legacy records to merge with App Store / Google Play
      // purchases before applying the final page window below.
      { $sort: { createdAt: -1 } },
      { $limit: skip + limit },

      {
        $lookup: {
          from: 'votes',
          localField: '_id',
          foreignField: 'paymentId',
          as: 'vote',

          pipeline: [
            {
              $lookup: {
                from: 'contestants',
                localField: 'contestantId',
                foreignField: '_id',
                as: 'contestantInfo',
                pipeline: [{ $project: { names: true, bio: true } }],
              },
            },

            { $match: { 'contestantInfo.0': { $exists: true } } },

            {
              $set: {
                contestantName: { $first: '$contestantInfo.names' },
                contestantBio: { $first: '$contestantInfo.bio' },

                contestantInfo: '$$REMOVE',
                paymentId: '$$REMOVE',
                voterId: '$$REMOVE',
                contestantId: '$$REMOVE',
                isDone: '$$REMOVE',
              },
            },
          ],
        },
      },

      {
        $set: {
          liveId: {
            $ifNull: [
              '$liveId',
              {
                $cond: {
                  if: { $eq: [{ $size: '$vote' }, 1] },
                  then: { $first: '$vote.liveId' },
                  else: NO_MATCH,
                },
              },
            ],
          },
          videoId: { $ifNull: ['$videoId', NO_MATCH] },
        },
      },

      {
        $lookup: {
          from: 'lives',
          localField: 'liveId',
          foreignField: '_id',
          as: 'liveDetails',

          pipeline: [
            {
              $project: {
                title: true,
                location: true,
                description: true,
                type: true,
                createdAt: true,
                updatedAt: true,
              },
            },
          ],
        },
      },

      {
        $lookup: {
          from: 'videos',
          localField: 'videoId',
          foreignField: '_id',
          as: 'videoDetails',

          pipeline: [
            {
              $project: {
                title: true,
                description: true,
                type: true,
                createdAt: true,
                updatedAt: true,
              },
            },
          ],
        },
      },

      {
        $set: {
          votePaymentDetails: { $ifNull: [{ $first: '$vote' }, '$$REMOVE'] },
          liveDetails: { $ifNull: [{ $first: '$liveDetails' }, '$$REMOVE'] },
          videoDetails: { $ifNull: [{ $first: '$videoDetails' }, '$$REMOVE'] },
        },
      },

      { $unset: ['isUsed', '__v', 'userId', 'videoId', 'liveId', 'vote'] },
    ])

    const storePurchases = await StorePurchaseModel.find({
      userId: toObjectId(userId),
      status: { $in: ['verified', 'revoked'] },
    })
      .sort({ purchasedAt: -1, createdAt: -1 })
      .limit(skip + limit)
      .lean()

    const storePaymentHistory = storePurchases.map((purchase) => ({
      _id: purchase._id,
      liveId: NO_MATCH,
      currency: purchase.currency ?? 'USD',
      amount: purchase.price ?? 0,
      fullName: '',
      email: '',
      status: purchase.status === 'verified' ? 'success' : 'reversed',
      method: purchase.provider,
      storeDetails: true,
      useCase: 'video-watch-premium',
      createdAt: purchase.purchasedAt ?? purchase.createdAt,
      updatedAt: purchase.updatedAt,
      videoDetails: purchase.contentTitle
        ? {
            _id: purchase.videoId,
            title: purchase.contentTitle,
            type: purchase.contentType,
            description: '',
            createdAt: purchase.createdAt,
            updatedAt: purchase.updatedAt,
          }
        : undefined,
      provider: purchase.provider,
      transactionId: purchase.transactionId,
      productId: purchase.productId,
    }))

    return [...payments, ...storePaymentHistory]
      .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
      .slice(skip, skip + limit)
  }

  static setPaymentShouldStoreDetails = async (paymentId: string, shouldStore: boolean) => {
    const payment = await PaymentModel.findByIdAndUpdate(
      paymentId,
      {
        $set: { storeDetails: shouldStore },
      },
      { new: true },
    )

    if (payment == null) {
      throw new OperationalError('invalid payment Id', 404)
    }

    return { shouldStore: payment.storeDetails }
  }

  static fetchWallet = async (user: LoggedInUser) => {
    let wallet: WalletDocument | null = null

    wallet = await WalletModel.findOne({ userId: user._id })

    if (wallet == null) {
      wallet = await WalletModel.create({
        userId: user._id,
      })
    }

    return Object.assign(wallet.toObject(), {
      _id: undefined,
      __v: undefined,
      userId: undefined,
    })
  }

  static authorizePayment = async ({
    currentUser,
    paymentDetailsId,
    amount,
  }: AuthorizePaymentInput) => {
    const paymentDetailsDocument = await PaymentDetailRepo.findOneById(paymentDetailsId)

    if (paymentDetailsDocument == null) {
      throw new OperationalError('invalid paymentdetails Id', 404)
    }

    if (paymentDetailsDocument.userId.toString() !== currentUser._id.toString()) {
      throw new OperationalError('You did not make this payment', 403)
    }

    if (paymentDetailsDocument.reusable === false) {
      throw new OperationalError('Details are not reusable', 403)
    }

    // TODO: check if payment details is expired

    const response = await Paystack.authorizePayment({
      email: currentUser.email,
      amount,
      authorization_code: paymentDetailsDocument.authorization_code,
    })

    if (response.status !== 'success') {
      throw new OperationalError('Charge failed', 400)
    }
  }

  static fetchPaymentDetails = async (currentUserId: string, query: ExpressRequestQuery) => {
    const paymentDetailsQuery = PaymentDetailRepo.findManyByUserId(currentUserId)
      .sort({ _id: -1 })
      .select({ userId: false })

    const paginatedResults = new QueryParamsFeatures(paymentDetailsQuery, {
      defaultLimit: 10,
      defaultPage: 1,
      queryParams: query,
    }).paginate().query

    return paginatedResults
  }

  static checkContentCosts = () => {
    const costs = {
      baseCurrency: 'USD',
      premiumMovie: env.PREMIUM_MOVIE_PRICE_USD,
      premiumSeason: env.PREMIUM_SEASON_PRICE_USD,
      accessDays: env.CONTENT_ACCESS_DAYS,
      storeProducts: {
        apple: {
          movie: env.APPLE_MOVIE_PRODUCT_ID,
          season: env.APPLE_SEASON_PRODUCT_ID,
        },
        google: {
          movie: env.GOOGLE_MOVIE_PRODUCT_ID,
          season: env.GOOGLE_SEASON_PRODUCT_ID,
        },
      },
      eventHourlyChargeNGN: env.EVENT_HOURLY_CHARGES_NGN,
      eventHourlyChargeUSD: env.EVENT_HOURLY_CHARGES_USD,
      payoutServiceCharge: env.PAYOUT_SERVICE_CHARGE,
    }

    return costs
  }

  static checkHasValidContentPayment = async ({
    contentId,
    contentType,
    currentUserId,
  }: CheckHasValidContentPaymentInput) => {
    if (contentType !== 'vod' && contentType !== 'live' && contentType !== 'season') {
      throw new OperationalError('allowed contentType is vod, season OR live', 400)
    }

    if (contentType === 'season') {
      const season = await SeasonModel.findById(contentId).select('video')
      if (!season) throw new OperationalError('season not found', 404)
      return StorePurchaseService.hasAccess({
        currentUserId,
        videoId: season.video.toString(),
        seasonId: season._id.toString(),
      })
    }

    if (contentType === 'vod') {
      const storeAccess = await StorePurchaseService.hasAccess({
        currentUserId,
        videoId: contentId,
      })
      if (storeAccess.canView) return storeAccess
    }

    const contentKey = contentType === 'live' ? 'liveId' : 'videoId'
    const validUseCases: PaymentUseCase[] =
      contentType === 'live'
        ? ['live-watch-exclusive']
        : ['video-watch-premium']

    const dateAgo = new Date()
    addDays(dateAgo, -30)

    const payment = await PaymentModel.findOne({
      userId: currentUserId,
      [contentKey]: contentId,
      status: 'success',
      isUsed: true,
      method: 'wallet',
      useCase: { $in: validUseCases },
      updatedAt: { $gt: dateAgo },
    })

    return {
      canView: !!payment,
    }
  }
}
