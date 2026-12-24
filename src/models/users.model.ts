import { HydratedDocumentFromSchema, InferSchemaType, Schema, model } from 'mongoose'
import { PhotoSchema } from './commonSchema'
import { OperationalError } from '../utils/OperationalError'

const schema = new Schema(
  {
    first_name: {
      type: String,
      lowercase: true,
      trim: true,
      required: true,
    },

    last_name: {
      type: String,
      lowercase: true,
      trim: true,
      default: '',
    },

    email: {
      type: String,
      trim: true,
      lowercase: true,
      required: [true, 'Email is required'],
      unique: true,
      // Accept standards-compliant addresses such as name+tag@example.com and
      // modern top-level domains. Request validation still performs the
      // stricter public API check before a document reaches this model.
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please fill a valid email address'],
    },

    // Stable subject supplied by Sign in with Apple. Apple may provide a
    // private relay email, so the subject is the account's durable identity.
    apple_sub: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },

    // Stable subject supplied by Google Sign-In.
    google_sub: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },

    country_code: {
      type: String,
      trim: true,
    },

    mobile: {
      type: String,
      trim: true,
    },

    password: {
      type: String,
      required: true,
    },

    pin: {
      type: String,
      // required: true,
    },

    role: {
      type: String,
      enum: [
        'customer',
        'channel',
        'tvshow',
        'event',
        'podcast',
        'admin',
        'superadmin',
        'giftcard-merchant',
      ],
      default: 'customer',
      required: true,
    },

    photo: PhotoSchema,

    auth_code: {
      type: Number,
    },

    auth_expiry: {
      type: Number,
    },

    verified: {
      type: Boolean,
      default: false,
    },

    approved: {
      type: Boolean,
      default: false,
    },

    suspended: {
      type: Boolean,
      default: false,
    },

    deleted: {
      type: Boolean,
      default: false,
    },

    gender: {
      type: String,
      enum: ['male', 'female', 'nil'],
    },

    dob: {
      type: Date,
    },

    country: {
      type: String,
      trim: true,
      lowercase: true,
    },

    videoQuality: {
      type: String,
      enum: ['automatic', '480p', '720p', '1080p'],
      required: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },

    methods: {
      async resetAuthFeilds(save: boolean) {
        this.auth_code = undefined
        this.auth_expiry = undefined

        if (save) {
          await this.save()
        }
      },

      throwIfDeleted(error?: OperationalError) {
        if (this.deleted) {
          throw error ?? new OperationalError('User Not Found', 404)
        }
      },

      restricted() {
        const user = this.toObject()

        return {
          ...user,
          auth_code: undefined,
          auth_expiry: undefined,
          verified: undefined,
          approved: undefined,
          suspended: undefined,
          updatedAt: undefined,
          password: undefined,
          pin: undefined,
          __v: undefined,
        }
      },
    },
  },
)

schema.pre('validate', function (next) {
  if (this.isNew) {
    this.videoQuality = this.role === 'customer' ? 'automatic' : '720p'
  }

  next()
})

export const UserModel = model('users', schema)

export type UserSchema = InferSchemaType<typeof schema>
export type UserDocument = HydratedDocumentFromSchema<typeof schema>
export type UserRole = UserSchema['role']
