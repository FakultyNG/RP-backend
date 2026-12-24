import { UserDocument, UserModel, UserSchema } from '../../models/users.model'
import { createPublicKey, randomBytes } from 'node:crypto'
import { decode, verify } from 'jsonwebtoken'
import { SettingsModel } from '../../models/userSettings.model'
import { UserRepo } from '../../repositories/UserRepo'
import { authCode } from '../../utils/strGen'
import Email from '../../utils/emailer'
import { TokenManager } from '../../utils/jwt'
import { OperationalError } from '../../utils/OperationalError'
import { Password } from '../../utils/Password'
import { MaybeSession, withMongoDBSession } from '../../utils/mongoDbSessionRunner'
import env from '../../env'
import { MulterFile, StringOrObjectId } from '../../types'
import { throwReasonIfAny } from '../../utils/promises'
import { MediaManagement } from '../media-management'
import { GetDefined } from '../../utils/GetDefined'
import { OAuth2Client } from 'google-auth-library'

type Role = UserSchema['role']

interface CreateUserInput {
  data: Record<string, any>
  role: Role
  image?: Express.Multer.File
}

export class AuthenticationService {
  private static appleKeysCache: { expiresAt: number; keys: Record<string, any> } | undefined

  private static googleClient = new OAuth2Client()

  private static appleKeys = async () => {
    if (this.appleKeysCache && this.appleKeysCache.expiresAt > Date.now()) {
      return this.appleKeysCache.keys
    }

    const response = await fetch('https://appleid.apple.com/auth/keys')
    if (!response.ok) throw new OperationalError('Unable to verify Apple sign in', 503)

    const body = (await response.json()) as { keys?: Array<Record<string, any>> }
    const keys = Object.fromEntries((body.keys ?? []).map((key) => [key.kid, key]))
    this.appleKeysCache = { keys, expiresAt: Date.now() + 60 * 60 * 1000 }
    return keys
  }

  private static verifyAppleIdentityToken = async (identityToken: string) => {
    const decoded = decode(identityToken, { complete: true })
    const header = decoded && typeof decoded === 'object' ? decoded.header : undefined
    const kid = header?.kid

    if (header?.alg !== 'RS256' || typeof kid !== 'string') {
      throw new OperationalError('Invalid Apple identity token', 401)
    }

    const appleKey = (await this.appleKeys())[kid]
    if (!appleKey) throw new OperationalError('Invalid Apple identity token', 401)

    try {
      const payload = verify(
        identityToken,
        createPublicKey({ key: appleKey, format: 'jwk' }),
        {
          algorithms: ['RS256'],
          issuer: 'https://appleid.apple.com',
          audience: env.APPLE_BUNDLE_ID,
        },
      )

      if (typeof payload === 'string' || !payload.sub) {
        throw new OperationalError('Apple identity token is incomplete', 401)
      }

      return {
        sub: payload.sub,
        email: typeof payload.email === 'string' ? payload.email.toLowerCase().trim() : undefined,
        emailVerified: payload.email_verified === true || payload.email_verified === 'true',
      }
    } catch (error) {
      if (error instanceof OperationalError) throw error
      throw new OperationalError('Invalid Apple identity token', 401)
    }
  }

  protected static _handleUserImageUpload = async (user: UserDocument, image?: MulterFile) => {
    if (!image) return

    const { Bucket, Key } = await MediaManagement.storeImageAndSubtitle(image)

    if (Bucket == null) {
      throw new OperationalError('could not upload photo', 500)
    }

    user.photo = {
      Bucket,
      Key,
    }
  }

  protected static _encryptPassword = async (userDocument: UserDocument, password: string) => {
    userDocument.password = await Password.encrypt(password.trim())
  }

  static createUser = async ({ data, role, image }: CreateUserInput) => {
    const {
      first_name,
      last_name,
      email,
      password,
      cpassword,
      country_code,
      mobile,
      gender,
      country,
      dob,
    } = data

    if (password !== cpassword) {
      throw new OperationalError('passwords do not match', 400)
    }

    if (!Password.isStrong(password)) {
      throw new OperationalError(
        'password is too weak: use capital letter, small letter, interger and not less than 8 character',
        400,
      )
    }

    const userDocument = new UserModel({
      first_name: first_name,
      last_name: last_name,
      email: email,
      country_code,
      mobile,
      role,
      gender,
      country,
      dob,
      verified: true,
      approved: true,
    })

    const settled = await Promise.allSettled([
      this._encryptPassword(userDocument, password),
      this._handleUserImageUpload(userDocument, image),
    ])

    throwReasonIfAny(settled)
    await userDocument.save()
    this._autoCreateUserSettingsOnSignUp(userDocument._id)
  }

  protected static _autoCreateUserSettingsOnSignUp = async (newUserId: StringOrObjectId) => {
    try {
      await SettingsModel.create({
        user_id: newUserId,
        video_quality: 'automatic',
      })
    } catch (e) {
      console.error('Error in creating settings for new user', newUserId)
    }
  }

  static sendResetPin = async (email: string) => {
    const pin = authCode(4)

    const userDocument = await UserModel.findOneAndUpdate(
      {
        email: email.toLowerCase().trim(),
      },
      { $set: { pin } },
    )

    if (userDocument == null) {
      throw new OperationalError('Invalid Email', 404)
    }

    await new Email(Email.makeRecepiant(userDocument)).sendResetPin(pin)
  }

  private static _createCustomerWithSession = async (
    data: Record<string, any>,
    session: MaybeSession,
  ) => {
    const { name, email, password } = data
    const preferredName = name?.trim()
    const normalizedEmail = email?.trim().toLowerCase()

    if (!preferredName || !normalizedEmail || !password) {
      throw new OperationalError(`All inputs are required.`, 400)
    }

    Password.checkIsStrongPasswordOrThrow(password)

    const pin = authCode(6)
    const pinExpiry = Date.now() + 1000 * 60 * 5 // 5 mins

    const userDocument = await UserRepo.getByEmail(normalizedEmail)

    if (userDocument) {
      if (userDocument.role !== 'customer' || userDocument.verified) {
        throw new OperationalError('An account with this email already exists. Please log in.', 409)
      }

      userDocument.first_name = preferredName
      userDocument.last_name = ''
      userDocument.auth_code = Number(pin)
      userDocument.auth_expiry = pinExpiry
      userDocument.approved = false
      userDocument.verified = false
      // A timed-out first attempt may have created the pending account before
      // email delivery failed. Treat signup as an idempotent retry and keep the
      // password the user just supplied.
      userDocument.password = await Password.encrypt(password)
      await userDocument.save({ session })
      await SettingsModel.updateOne(
        { user_id: userDocument._id },
        { $setOnInsert: { video_quality: 'automatic' } },
        { upsert: true, session },
      )
      await new Email(Email.makeRecepiant(userDocument)).sendVerifyEmail(pin)
      return userDocument.restricted()
    }

    const newUserDocument = await new UserModel({
      email: normalizedEmail,
      last_name: '',
      first_name: preferredName,
      auth_code: pin,
      role: 'customer',
      auth_expiry: pinExpiry,
      password: await Password.encrypt(password),
    }).save({ session })

    await SettingsModel.updateOne(
      { user_id: newUserDocument._id },
      { $setOnInsert: { video_quality: 'automatic' } },
      { upsert: true, session },
    )
    await new Email(Email.makeRecepiant(newUserDocument)).sendVerifyEmail(pin)
    return newUserDocument.restricted()
  }

  private static _getPasswordResetTokenWithSession = async (
    email: string,
    session: MaybeSession,
  ) => {
    const code = authCode(6)

    const userDocument = GetDefined.userDocument(
      await UserModel.findOneAndUpdate(
        { email },
        {
          auth_expiry: Date.now() + 10 * 60 * 1000, //code expires in 10 minutes
          auth_code: code,
        },
        {
          session,
        },
      ),
    )

    await new Email(Email.makeRecepiant(userDocument)).sendResetPasswordToken(code)
  }

  private static _getVerificationTokenWithSession = async (
    email: string,
    session: MaybeSession,
  ) => {
    const pin = authCode(6)

    const userDocument = GetDefined.userDocument(
      await UserModel.findOneAndUpdate(
        {
          email,
        },
        {
          verified: false,
          approved: false,
          auth_code: Number(pin),
          auth_expiry: Date.now() + 1000 * 60 * 5,
        },
        { session },
      ),
    )

    await new Email(Email.makeRecepiant(userDocument)).sendVerifyEmail(pin)
  }

  // ************* Public *************

  static validateToken = async (token: unknown, type: 'access' | 'refresh') => {
    if (typeof token !== 'string') {
      throw new OperationalError('required token must be a string', 404, { valid: false })
    }

    // this throws
    const authUser = await TokenManager.decode(token, type)

    if (!authUser || typeof authUser !== 'object') {
      throw new OperationalError(`invalid ${type} token/expired`, 404, { valid: false })
    }

    return true
  }

  static refreshAccessToken = async (refreshToken: string) => {
    const payload = await TokenManager.decode(refreshToken, 'refresh')
    const userDocument = GetDefined.userDocument(await UserModel.findById(payload.id))

    if (userDocument == null) {
      throw new OperationalError('Please Login', 401)
    }

    return {
      accessToken: TokenManager.sign('access', TokenManager.makePayload(userDocument)),
    }
  }

  static changePassword = async (data: Record<string, any>) => {
    const { email, pin, password, cpassword } = data

    if (!email || !pin || !password || !cpassword) {
      throw new OperationalError('all input are required', 400)
    }

    const userDocument = GetDefined.userDocument(
      await UserModel.findOne({
        email: email,
        auth_code: Number(pin),
      }),
      'Invalid credentials supplied',
    )

    Password.checkIsSameOrThrow(password, cpassword)
    Password.checkIsStrongPasswordOrThrow(password)

    if (userDocument.auth_expiry && Date.now() > Number(userDocument.auth_expiry)) {
      await userDocument.resetAuthFeilds(true)
      throw new OperationalError('password reset token has expired', 400)
    }

    userDocument.password = await Password.encrypt(password)
    await userDocument.resetAuthFeilds(true)
  }

  static getVerificationToken = async (email: string) => {
    await withMongoDBSession(this._getVerificationTokenWithSession, email)
  }

  static getPasswordResetToken = async (email: string) => {
    await withMongoDBSession(this._getPasswordResetTokenWithSession, email)
  }

  static createPin = async (data: Record<string, string>) => {
    const { email, pin, cpin } = data

    if (!email || !pin || !cpin) {
      throw new OperationalError('onboarding user email and pins are needed to continue', 400)
    }

    if (pin !== cpin) {
      throw new OperationalError('pins do not match', 404)
    }

    GetDefined.userDocument(
      await UserModel.findOneAndUpdate({ email }, { $set: { pin } }, { new: true }),
    )
  }

  static createCustomer = async (data: Record<string, any>) => {
    return await withMongoDBSession(this._createCustomerWithSession, data)
  }

  protected static _sharedSigninSteps = async (email: string, password: string) => {
    const userDocument = GetDefined.userDocument(await UserRepo.getByEmail(email.toLowerCase()))

    if (!userDocument) {
      throw new OperationalError('user does not exist', 404)
    }

    userDocument.throwIfDeleted()

    if (userDocument.suspended) {
      throw new OperationalError(
        'you have been suspended from using our services, contact the admin',
        404,
      )
    }

    const passVerify = await Password.compare(password, userDocument.password)

    if (!passVerify) {
      throw new OperationalError('incorrect password', 404)
    }

    return userDocument
  }

  private static _getUserAuthPayload = (userDocument: UserDocument) => {
    const tokenPayload = TokenManager.makePayload(userDocument)
    const token = TokenManager.sign('access', tokenPayload)

    return {
      token,
      tokenPayload,
    }
  }

  static adminSignIn = async (email: string, password: string) => {
    const adminDocument = await this._sharedSigninSteps(email, password)

    if (
      !['channel', 'tvshow', 'event', 'podcast', 'admin', 'superadmin'].includes(adminDocument.role)
    ) {
      throw new OperationalError('Admin login: not available to you', 400)
    }

    return this._getUserAuthPayload(adminDocument)
  }

  static adminForceClientSignIn = async (email: string) => {
    const clientDocument = await UserModel.findOne({ email: email.toLowerCase() })

    if (clientDocument == null) {
      throw new OperationalError('Invalid email address', 404)
    }

    if (!['channel', 'tvshow', 'event', 'podcast'].includes(clientDocument.role)) {
      throw new OperationalError('Only client details can be retrived', 400)
    }

    return this._getUserAuthPayload(clientDocument)
  }

  static signIn = async (email: string, password: string) => {
    const userDocument = await this._sharedSigninSteps(email, password)

    if (userDocument.verified) {
      const payload = TokenManager.makePayload(userDocument)
      const token = TokenManager.sign('access', payload)
      const refToken = TokenManager.sign('refresh', payload)

      return {
        _id: userDocument._id,
        email: userDocument.email,
        role: userDocument.role,
        accessToken: token,
        refreshToken: refToken,
      }
    }

    const pin = authCode(6)
    await UserRepo.updateById(userDocument.id, {
      auth_code: Number(pin),
      auth_expiry: Date.now() + 1000 * 60 * 5,
    })

    await new Email({
      firstName: userDocument.first_name,
      lastName: userDocument.last_name,
      email: userDocument.email,
    }).sendVerifyEmail(pin)

    throw new OperationalError('Please check your email for your verification code', 400)
  }

  static signInWithApple = async (identityToken: string, firstName?: string, lastName?: string) => {
    if (!identityToken || typeof identityToken !== 'string') {
      throw new OperationalError('Apple identity token is required', 400)
    }

    const appleIdentity = await this.verifyAppleIdentityToken(identityToken)
    let userDocument = await UserModel.findOne({ apple_sub: appleIdentity.sub })

    // Linking by Apple's verified email lets existing customers use Apple
    // without creating a second account. The durable lookup thereafter is the
    // Apple subject, including for private relay addresses.
    if (!userDocument && appleIdentity.email && appleIdentity.emailVerified) {
      userDocument = await UserModel.findOne({ email: appleIdentity.email, role: 'customer' })
      if (userDocument) {
        userDocument.apple_sub = appleIdentity.sub
        await userDocument.save()
      }
    }

    if (!userDocument) {
      if (!appleIdentity.email) {
        throw new OperationalError('Apple did not provide an email for this account', 401)
      }

      const generatedPassword = randomBytes(32).toString('hex')
      userDocument = await new UserModel({
        first_name: (firstName?.trim() || 'Apple User').slice(0, 80),
        last_name: (lastName?.trim() || '').slice(0, 80),
        email: appleIdentity.email,
        apple_sub: appleIdentity.sub,
        password: await Password.encrypt(generatedPassword),
        role: 'customer',
        verified: true,
        approved: true,
      }).save()
      await this._autoCreateUserSettingsOnSignUp(userDocument._id)
    }

    userDocument.throwIfDeleted()
    if (userDocument.role !== 'customer') {
      throw new OperationalError('Apple sign in is available for customer accounts only', 403)
    }
    if (userDocument.suspended) throw new OperationalError('you have been suspended from using our services, contact the admin', 403)

    const payload = TokenManager.makePayload(userDocument)
    const accessToken = TokenManager.sign('access', payload)
    const refreshToken = TokenManager.sign('refresh', payload)

    return {
      _id: userDocument._id,
      email: userDocument.email,
      role: userDocument.role,
      accessToken,
      refreshToken,
    }
  }

  static signInWithGoogle = async (idToken: string) => {
    if (!idToken || typeof idToken !== 'string') {
      throw new OperationalError('Google ID token is required', 400)
    }
    if (!env.GOOGLE_WEB_CLIENT_ID) {
      throw new OperationalError('Google sign in is not configured', 503)
    }

    let payload
    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken,
        audience: env.GOOGLE_WEB_CLIENT_ID,
      })
      payload = ticket.getPayload()
    } catch {
      throw new OperationalError('Invalid Google ID token', 401)
    }

    const googleSub = payload?.sub
    const email = payload?.email?.toLowerCase().trim()
    if (!googleSub || !email || payload?.email_verified !== true) {
      throw new OperationalError('Google account email could not be verified', 401)
    }

    let userDocument = await UserModel.findOne({ google_sub: googleSub })
    if (!userDocument) {
      userDocument = await UserModel.findOne({ email, role: 'customer' })
      if (userDocument) {
        userDocument.google_sub = googleSub
        await userDocument.save()
      }
    }

    if (!userDocument) {
      const providerName = (payload.name || [payload.given_name, payload.family_name]
        .filter(Boolean)
        .join(' ')).trim()
      const generatedPassword = randomBytes(32).toString('hex')
      userDocument = await new UserModel({
        first_name: (providerName || 'Google User').slice(0, 80),
        last_name: '',
        email,
        google_sub: googleSub,
        password: await Password.encrypt(generatedPassword),
        role: 'customer',
        verified: true,
        approved: true,
      }).save()
      await this._autoCreateUserSettingsOnSignUp(userDocument._id)
    }

    userDocument.throwIfDeleted()
    if (userDocument.role !== 'customer') {
      throw new OperationalError('Google sign in is available for customer accounts only', 403)
    }
    if (userDocument.suspended) {
      throw new OperationalError('you have been suspended from using our services, contact support', 403)
    }

    const tokenPayload = TokenManager.makePayload(userDocument)
    return {
      _id: userDocument._id,
      email: userDocument.email,
      role: userDocument.role,
      accessToken: TokenManager.sign('access', tokenPayload),
      refreshToken: TokenManager.sign('refresh', tokenPayload),
    }
  }

  static verifyAccount = async (email: string, token: number) => {
    const userDocument = GetDefined.userDocument(await UserRepo.getByEmail(email.trim().toLowerCase()))

    if (userDocument.suspended) {
      throw new OperationalError(
        'you have been suspended from using our services, contact the admin',
        400,
      )
    }

    if (userDocument.verified) {
      throw new OperationalError('user account is already verified', 400)
    }

    if (token != userDocument.auth_code) {
      throw new OperationalError('invalid token', 400)
    }

    if (userDocument.auth_expiry && Date.now() > userDocument.auth_expiry) {
      throw new OperationalError('token has expired!', 400)
    }

    await UserRepo.updateById(userDocument._id.toString(), {
      verified: true,
      approved: true,
      auth_code: null,
      auth_expiry: null,
    })

    const payload = TokenManager.makePayload(userDocument)
    const accessToken = TokenManager.sign('access', payload)
    const refreshToken = TokenManager.sign('refresh', payload)

    return {
      ...payload,
      _id: userDocument.id,
      accessToken,
      refreshToken,
      // Compatibility for older mobile builds.
      token: accessToken,
    }
  }
}
