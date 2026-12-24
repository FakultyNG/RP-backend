import { HydratedDocumentFromSchema, InferSchemaType, Schema, model } from 'mongoose'
import { PhotoSchema } from './commonSchema'
import { addYears, addYearsClone } from '../utils/date'

export const videoTypes = ['movie', 'series', 'music-video', 'skit'] as const
export const videoFormats = ['standard', 'vertical', 'short-film'] as const

const schema = new Schema(
  {
    adminId: {
      type: Schema.Types.ObjectId,
      ref: 'users',
      required: true,
    },

    title: {
      type: String,
      required: [true, 'A video must have a title'],
    },

    type: {
      type: String,
      enum: videoTypes,
      required: true,
    },

    format: {
      type: String,
      enum: videoFormats,
      default: 'standard',
      index: true,
    },

    landscapePhoto: {
      type: PhotoSchema,
      required: true,
    },

    portraitPhoto: {
      type: PhotoSchema,
      required: true,
    },

    cardPortraitPhoto: {
      type: PhotoSchema,
    },

    showCardDetails: {
      type: Boolean,
      default: true,
    },

    videoUpload: {
      type: Schema.Types.ObjectId,
      ref: 'video_uploads',
      sparse: true,
      default: null,
    },

    trailerUpload: {
      type: Schema.Types.ObjectId,
      ref: 'video_uploads',
      sparse: true,
      default: null,
    },

    description: {
      type: String,
      trim: true,
    },

    primaryColor: {
      type: String,
      required: true,
    },

    vidClass: {
      type: String,
      enum: ['free', 'premium'],
      required: true,
    },

    isReeplayOriginal: {
      type: Boolean,
      default: false,
      index: true,
    },

    pg: {
      type: String,
      required: true,
    },
    genre: [
      {
        type: Schema.Types.ObjectId,
        ref: 'genre_enums',
      },
    ],

    category: [
      {
        type: Schema.Types.ObjectId,
        ref: 'category_enums',
      },
    ],

    cast: [
      {
        type: Schema.Types.ObjectId,
        ref: 'cast_enums',
      },
    ],

    releaseDate: {
      type: Date,
      sparse: true,
    },

    expiryDate: Date,

    isVideoReady: {
      type: Boolean,
      default: false,
    },

    isTrailerReady: {
      type: Boolean,
      defualt: false,
    },

    runtime: {
      type: String,
    },

    defaultRating: {
      type: Number,
    },

    featured: {
      type: Boolean,
      default: false,
    },

    featuredSource: {
      type: String,
      enum: ['manual', 'automatic'],
    },

    featuredAt: Date,
    featuredScore: Number,
    autoFeaturedBlockedUntil: Date,

    upcoming: {
      type: Boolean,
      default: false,
    },

    availabilityNotificationSentAt: Date,
    availabilityNotificationProcessingAt: Date,
    availabilityNotificationAttemptCount: {
      type: Number,
      default: 0,
    },
    availabilityNotificationLastError: String,

    // TODO: Offload to a different collection
    upcomingSubscribers: {
      type: [
        {
          type: Schema.Types.ObjectId,
          ref: 'users',
        },
      ],
      default: [],
    },

    feat_expiry: {
      type: Date,
    },

    verticalFeatured: {
      type: Boolean,
      default: false,
      index: true,
    },

    verticalFeaturedSource: {
      type: String,
      enum: ['manual', 'automatic'],
    },

    verticalFeaturedAt: Date,
    verticalFeaturedScore: Number,
    verticalFeaturedOrder: Number,
    vertical_feat_expiry: Date,

    videoLink: String,
    trailerLink: String,
    artistName: String,

    // Optional view-only sales reporting for the content licensor/owner.
    // The report is disabled until an email and cadence are explicitly set.
    licensorEmail: { type: String, trim: true, lowercase: true, default: null },
    ownerReportEnabled: { type: Boolean, default: false },
    ownerReportFrequency: {
      type: String,
      enum: ['daily', 'weekly', 'monthly'],
      default: 'weekly',
    },
    ownerReportTimezone: { type: String, default: 'Africa/Lagos' },
    ownerReportTokenVersion: { type: Number, default: 1 },
    ownerReportNextAt: Date,
    ownerReportLastAt: Date,

    active: {
      type: Boolean,
      default: true,
    },

    draft: {
      type: Boolean,
      default: false,
      index: true,
    },

    showViews: {
      type: Boolean,
      default: true,
    },

    likesCount: {
      type: Number,
      default: 0,
    },

    viewsCount: {
      type: Number,
      default: 0,
    },

    totalRatings: {
      type: Number,
      default: 0,
    },

    averageRating: {
      type: Number,
      default: 0,
    },

    engagements: {
      type: Number,
      default: 0,
    },

    commentsCount: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  },
)

schema.pre('save', function (next) {
  if (this.releaseDate && this.releaseDate.getTime() > Date.now()) {
    this.upcoming = true
  }

  if (this.isNew == false) return next()

  this.isVideoReady = typeof this.videoLink === 'string' || false
  this.isTrailerReady = typeof this.trailerLink === 'string' || false

  if (this.expiryDate == null && this.releaseDate) {
    this.expiryDate = addYearsClone(this.releaseDate, 1)
  }

  next()
})

schema.index({ engagements: -1 })
schema.index({ featured: 1, featuredSource: 1, feat_expiry: 1 })
schema.index({ verticalFeatured: 1, verticalFeaturedSource: 1, verticalFeaturedOrder: 1, vertical_feat_expiry: 1 })
schema.index({ isVideoReady: 1, isTrailerReady: 1 }, { name: '_videosReady' })
schema.index({ expiryDate: 1, upcoming: 1 }, { name: '_upcoming' })
schema.index(
  { upcoming: 1, releaseDate: 1, availabilityNotificationSentAt: 1 },
  { name: '_dueAvailabilityNotification' },
)
schema.index({ type: 1, title: 1 }, { unique: true, name: '_uniqueTitlePerType' })

export const VideoModel = model('videos', schema)
export type VideoSchema = InferSchemaType<typeof schema>
export type Video = HydratedDocumentFromSchema<typeof schema>
