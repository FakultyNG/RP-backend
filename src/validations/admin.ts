import Joi from 'joi'

import {
  CURRENCY_SCHEMA,
  FLOATS_REG,
  ISO_STRING_SCHEMA,
  LIVE_TYPE_SCHEMA,
  MONGO_DB_OBJECT_ID_ARRAY_SCHEMA,
  MONGO_DB_OBJECT_ID_SCHEMA,
  NUMERIC_REG,
  PHOTO_SCHEMA,
  STRING_SCHEMA,
  VIDEO_CLASS_SCHEMA,
} from './common'

export const addEpisodeSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  description: STRING_SCHEMA.optional(),
  videoLink: STRING_SCHEMA.optional(),
  trailerLink: STRING_SCHEMA.optional(),

  video: Joi.object().optional(), // file
  trailer: Joi.object().optional(), // file
  videoUploadId: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  trailerUploadId: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  draft: Joi.boolean().default(false),
  recapStartSeconds: Joi.number().min(0).optional(),
  recapEndSeconds: Joi.number().greater(Joi.ref('recapStartSeconds')).optional(),
  introStartSeconds: Joi.number().min(0).optional(),
  introEndSeconds: Joi.number().greater(Joi.ref('introStartSeconds')).optional(),
})
  .oxor('trailerLink', 'trailer', 'trailerUploadId')
  .oxor('video', 'videoLink', 'videoUploadId')
  .custom((value, helpers) =>
    value.draft || value.video || value.videoLink || value.videoUploadId
      ? value
      : helpers.message({ custom: 'A video is required unless the episode is saved as a draft' }),
  )

export const editEpisodeSchema = Joi.object({
  title: STRING_SCHEMA,
  description: Joi.string().allow(''),
  videoLink: STRING_SCHEMA,
  trailerLink: STRING_SCHEMA,
  video: Joi.object(),
  trailer: Joi.object(),
  videoUploadId: MONGO_DB_OBJECT_ID_SCHEMA,
  trailerUploadId: MONGO_DB_OBJECT_ID_SCHEMA,
  draft: Joi.boolean(),
  recapStartSeconds: Joi.number().min(0).allow(null),
  recapEndSeconds: Joi.number().min(0).allow(null),
  introStartSeconds: Joi.number().min(0).allow(null),
  introEndSeconds: Joi.number().min(0).allow(null),
})
  .oxor('trailerLink', 'trailer', 'trailerUploadId')
  .oxor('video', 'videoLink', 'videoUploadId')
  .or(
    'title',
    'description',
    'videoLink',
    'trailerLink',
    'video',
    'trailer',
    'videoUploadId',
    'trailerUploadId',
    'draft',
    'recapStartSeconds',
    'recapEndSeconds',
    'introStartSeconds',
    'introEndSeconds',
  )

export const addMovieOrSkitSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  pg: STRING_SCHEMA.required(),
  releasedDate: ISO_STRING_SCHEMA.required(),
  primaryColor: STRING_SCHEMA.required(),

  // enums
  category: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.required(),
  genre: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.max(3).required(),
  cast: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.max(10).required(),

  // maps to details in UI
  description: STRING_SCHEMA.required(),
  runtime: STRING_SCHEMA,
  defaultRating: STRING_SCHEMA.pattern(FLOATS_REG),

  // files
  landscapePoster: Joi.object().required(),
  portraitPoster: Joi.object().required(),
  cardPortraitPoster: Joi.object().optional(),
  showCardDetails: Joi.boolean(),

  trailer: Joi.object().optional(), // file
  trailerUploadId: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  trailerLink: STRING_SCHEMA.optional(),

  active: Joi.boolean(),
  showViews: Joi.boolean(),

  video: Joi.object().optional(), //file
  videoUploadId: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  videoLink: STRING_SCHEMA.optional(),
  vidClass: VIDEO_CLASS_SCHEMA.required(),
  isReeplayOriginal: Joi.boolean(),
  format: Joi.string().valid('standard', 'short-film').default('standard'),
  draft: Joi.boolean().default(false),

  expiryDate: ISO_STRING_SCHEMA,
  licensorEmail: Joi.string().trim().email().allow('', null),
  ownerReportEnabled: Joi.boolean(),
  ownerReportFrequency: Joi.string().valid('daily', 'weekly', 'monthly'),
  ownerReportTimezone: Joi.string().trim().max(80),
})
  .oxor('trailerLink', 'trailer', 'trailerUploadId')
  .oxor('video', 'videoLink', 'videoUploadId')
  .custom((value, helpers) =>
    value.draft ||
    ((value.video || value.videoLink || value.videoUploadId) &&
      (value.trailer || value.trailerLink || value.trailerUploadId))
      ? value
      : helpers.message({ custom: 'Main video and trailer are required unless saved as a draft' }),
  )

export const addSeriesSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  pg: STRING_SCHEMA.pattern(NUMERIC_REG).required(),
  vidClass: VIDEO_CLASS_SCHEMA.required(),
  isReeplayOriginal: Joi.boolean(),
  format: Joi.string().valid('standard', 'vertical').default('standard'),
  category: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.required(),
  releasedDate: ISO_STRING_SCHEMA.required(),
  runtime: STRING_SCHEMA.optional(),
  primaryColor: STRING_SCHEMA.required(),
  defaultRating: STRING_SCHEMA.pattern(FLOATS_REG).required(),

  description: STRING_SCHEMA,

  // files
  landscapePoster: Joi.object().required(),
  portraitPoster: Joi.object().required(),
  cardPortraitPoster: Joi.object().optional(),
  showCardDetails: Joi.boolean(),

  trailer: Joi.object().optional(), // file
  trailerUploadId: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  trailerLink: STRING_SCHEMA.optional(),

  active: Joi.boolean(),
  showViews: Joi.boolean(),

  //
  genre: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.required(),
  cast: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.required(),
  expiryDate: ISO_STRING_SCHEMA,
  licensorEmail: Joi.string().trim().email().allow('', null),
  ownerReportEnabled: Joi.boolean(),
  ownerReportFrequency: Joi.string().valid('daily', 'weekly', 'monthly'),
  ownerReportTimezone: Joi.string().trim().max(80),
}).oxor('trailerLink', 'trailer', 'trailerUploadId')

export const addMusicVideoSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  pg: STRING_SCHEMA.required(),
  vidClass: VIDEO_CLASS_SCHEMA.required(),
  isReeplayOriginal: Joi.boolean(),
  category: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.required(),
  releasedDate: ISO_STRING_SCHEMA.required(),
  runtime: STRING_SCHEMA.required(),
  defaultRating: STRING_SCHEMA.pattern(FLOATS_REG).required(),
  artistName: STRING_SCHEMA.required(),
  expiryDate: ISO_STRING_SCHEMA,
  primaryColor: STRING_SCHEMA.required(),

  description: STRING_SCHEMA,

  genre: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA,

  // files
  landscapePoster: Joi.object().required(),
  portraitPoster: Joi.object().required(),
  cardPortraitPoster: Joi.object().optional(),
  showCardDetails: Joi.boolean(),

  video: Joi.object().optional(), // file
  videoUploadId: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  videoLink: STRING_SCHEMA.optional(),

  active: Joi.boolean(),
  showViews: Joi.boolean(),

  trailerLink: STRING_SCHEMA.optional(), // file
  trailer: Joi.object().optional(),
  trailerUploadId: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  draft: Joi.boolean().default(false),
  licensorEmail: Joi.string().trim().email().allow('', null),
  ownerReportEnabled: Joi.boolean(),
  ownerReportFrequency: Joi.string().valid('daily', 'weekly', 'monthly'),
  ownerReportTimezone: Joi.string().trim().max(80),
})
  .oxor('trailerLink', 'trailer', 'trailerUploadId')
  .oxor('video', 'videoLink', 'videoUploadId')
  .custom((value, helpers) =>
    value.draft ||
    ((value.video || value.videoLink || value.videoUploadId) &&
      (value.trailer || value.trailerLink || value.trailerUploadId))
      ? value
      : helpers.message({ custom: 'Main video and trailer are required unless saved as a draft' }),
  )

export const editVideoSchema = Joi.object({
  title: STRING_SCHEMA,
  pg: STRING_SCHEMA,
  vidClass: VIDEO_CLASS_SCHEMA,
  isReeplayOriginal: Joi.boolean(),
  format: Joi.string().valid('standard', 'vertical', 'short-film'),
  releasedDate: ISO_STRING_SCHEMA,
  runtime: STRING_SCHEMA,
  defaultRating: STRING_SCHEMA.pattern(FLOATS_REG),
  artistName: STRING_SCHEMA,
  expiryDate: ISO_STRING_SCHEMA,
  description: STRING_SCHEMA,
  primaryColor: STRING_SCHEMA,

  category: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA,
  genre: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA,
  cast: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA,

  // files
  landscapePoster: Joi.object(),
  portraitPoster: Joi.object(),
  cardPortraitPoster: Joi.object(),
  showCardDetails: Joi.boolean(),

  video: Joi.object(), // file
  videoUploadId: MONGO_DB_OBJECT_ID_SCHEMA,
  videoLink: STRING_SCHEMA,
  removeVideo: Joi.boolean(),

  active: Joi.boolean(),
  upcoming: Joi.boolean(),
  showViews: Joi.boolean(),
  draft: Joi.boolean(),

  trailerLink: STRING_SCHEMA, // file
  trailer: Joi.object(),
  trailerUploadId: MONGO_DB_OBJECT_ID_SCHEMA,
  removeTrailer: Joi.boolean(),
  licensorEmail: Joi.string().trim().email().allow('', null),
  ownerReportEnabled: Joi.boolean(),
  ownerReportFrequency: Joi.string().valid('daily', 'weekly', 'monthly'),
  ownerReportTimezone: Joi.string().trim().max(80),
})
  .oxor('videoLink', 'video', 'videoUploadId', 'removeVideo')
  .oxor('trailerLink', 'trailer', 'trailerUploadId', 'removeTrailer')

export const addSubtitleSchema = Joi.object({
  parentId: MONGO_DB_OBJECT_ID_SCHEMA.required(),
  parentType: STRING_SCHEMA.valid('vod', 'episode').required(),
  language: STRING_SCHEMA.required(),
  subtitle: Joi.object().required(),
})

export const getPhotoURLSchema = {
  body: Joi.object({
    bucket: STRING_SCHEMA.required(),
    key: STRING_SCHEMA.required(),
  }),
}

export const addLiveSchema = Joi.object({
  clientId: MONGO_DB_OBJECT_ID_SCHEMA.required(),
  creatorType: STRING_SCHEMA.valid('admin', 'client').required(),
  title: STRING_SCHEMA.required(),
  subTitle: STRING_SCHEMA,
  pg: STRING_SCHEMA.invalid('Select').required(),
  start: ISO_STRING_SCHEMA.required(),
  expiry: ISO_STRING_SCHEMA.required(),
  coverPhoto: Joi.object().required(),
  category: MONGO_DB_OBJECT_ID_ARRAY_SCHEMA.min(1).required(),
  previewVideo: Joi.when('type', {
    is: 'channel',
    then: Joi.object().optional(),
    otherwise: Joi.object().required(),
  }),
  channelLogo: Joi.when('type', {
    is: 'channel',
    then: Joi.object().optional(),
    otherwise: Joi.forbidden(),
  }),
  description: STRING_SCHEMA.required(),
  vidClass: VIDEO_CLASS_SCHEMA.required(),
  type: LIVE_TYPE_SCHEMA.required(),
  sponsored: Joi.boolean(),
  upcoming: Joi.boolean(),
  popular: Joi.boolean(),
  location: STRING_SCHEMA.required(),
  licensorEmail: Joi.string().trim().email().allow('', null),
  ownerReportEnabled: Joi.boolean(),
  ownerReportFrequency: Joi.string().valid('daily', 'weekly', 'monthly'),
  ownerReportTimezone: Joi.string().trim().max(80),
})

export const createUpcomingEventSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  type: STRING_SCHEMA.valid('movie', 'series', 'music video', 'documentary', 'skit').required(),
  details: STRING_SCHEMA.required(),
  releaseDate: ISO_STRING_SCHEMA.required(),
  active: Joi.boolean(),
  trailerLink: STRING_SCHEMA,
  trailer: Joi.object(),
  portraitPhoto: Joi.object().required(),
  landscapePhoto: Joi.object().required(),
})

export const createPlanSchema = {
  body: Joi.object({
    title: STRING_SCHEMA.required(),
    months: Joi.number().min(0).valid(1, 3, 6, 12).required(),
    price: Joi.number().min(0).required(),
    details: STRING_SCHEMA.required(),
  }),
}

export const updatePlanSchema = {
  body: Joi.object({
    title: STRING_SCHEMA.optional(),
    months: Joi.number().min(0).valid(1, 3, 6, 12).optional(),
    price: Joi.number().min(0).optional(),
    details: STRING_SCHEMA.optional(),
  }),
}

export const createTrailerSchema = {
  body: Joi.object({
    video_id: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
    video_title: STRING_SCHEMA.optional(),
    details: STRING_SCHEMA.optional(),
    video_upload: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  }),
}

export const updateTrailerSchema = {
  body: Joi.object({
    video_id: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
    video_title: STRING_SCHEMA.optional(),
    details: STRING_SCHEMA.optional(),
    video_upload: MONGO_DB_OBJECT_ID_SCHEMA.optional(),
  }).or('video_id', 'video_title', 'details', 'video_upload'),
}

export const createGiftCardSchema = {
  body: Joi.object({
    amount: Joi.number().min(0).required(),
    currency: CURRENCY_SCHEMA.required(),
  }),
}

export const updatePayOutReqStatusSchema = {
  body: Joi.object({
    status: STRING_SCHEMA.valid('processing', 'reversed', 'rejected', 'completed').required(),
  }),
}

export const addFeaturedContentSchema = {
  body: Joi.object({
    id: MONGO_DB_OBJECT_ID_SCHEMA.required(),
    expiry: STRING_SCHEMA.isoDate().required(),
    type: STRING_SCHEMA.valid('event', 'vod').required(),
    placement: STRING_SCHEMA.valid('home', 'vertical').default('home'),
    order: Joi.number().integer().min(1).max(5),
  }),
}

export const replaceTopTenSchema = {
  body: Joi.object({
    videoIds: Joi.array().items(MONGO_DB_OBJECT_ID_SCHEMA.required()).max(10).unique().required(),
  }),
}

export const addGenreSchema = {
  body: Joi.object({
    name: STRING_SCHEMA.required(),
    position: Joi.number().required(),
  }),
}

export const addCastSchema = {
  body: Joi.object({
    name: STRING_SCHEMA.required(),
    title: STRING_SCHEMA.required(),
    description: STRING_SCHEMA.required(),
    selectButtonType: STRING_SCHEMA.valid('book-now', 'fan-page'),
    link: STRING_SCHEMA,
  }),
}

export const editCastSchema = {
  body: Joi.object({
    name: STRING_SCHEMA,
    title: STRING_SCHEMA,
    description: STRING_SCHEMA,
    selectButtonType: STRING_SCHEMA.valid('book-now', 'fan-page'),
    link: STRING_SCHEMA,
  }),
}

export const addCategorySchema = {
  body: Joi.object({
    name: STRING_SCHEMA.required(),
    position: Joi.number().integer().min(1).required(),
    location: STRING_SCHEMA.valid(
      'Homepage',
      'Live/Channels',
      'Live/Events',
      'Live/Tv Shows',
      'Live/Sports',
      'Live/Podcast',
    ),
    active: Joi.boolean(),
  }),
}

export const updateCategorySchema = {
  body: Joi.object({
    name: STRING_SCHEMA,
    position: Joi.number().integer().min(1),
    location: STRING_SCHEMA.valid(
      'Homepage',
      'Live/Channels',
      'Live/Events',
      'Live/Tv Shows',
      'Live/Sports',
      'Live/Podcast',
    ),
    active: Joi.boolean(),
  }).or('name', 'position', 'location', 'active'),
}

export const updateGenreSchema = {
  body: Joi.object({
    name: STRING_SCHEMA,
    position: Joi.number(),
  }).or('name', 'position'),
}

export const createAdminORSuperAdminSchema = {
  body: Joi.object({
    first_name: STRING_SCHEMA.required(),
    last_name: STRING_SCHEMA.required(),
    email: STRING_SCHEMA.email().required(),
    password: STRING_SCHEMA.required(),
    cpassword: STRING_SCHEMA.required(),
    country_code: STRING_SCHEMA.required(),
    mobile: STRING_SCHEMA.required(),
    gender: STRING_SCHEMA.valid('male', 'female', 'nil'),
    dob: STRING_SCHEMA.isoDate(),
    country: STRING_SCHEMA,
  }),
}

export const createClientSchema = {
  body: Joi.object({
    first_name: STRING_SCHEMA.required(),
    last_name: STRING_SCHEMA.required(),
    email: STRING_SCHEMA.email().required(),
    password: STRING_SCHEMA.required(),
    cpassword: STRING_SCHEMA.required(),
    country_code: STRING_SCHEMA.required(),
    mobile: STRING_SCHEMA.required(),
    verified: Joi.boolean().required(),
    client_type: STRING_SCHEMA.valid('channel', 'tvshow', 'event', 'podcast').required(),
    gender: STRING_SCHEMA.valid('male', 'female', 'nil'),
    dob: STRING_SCHEMA.isoDate(),
    country: STRING_SCHEMA,
  }),
}

export const createAdSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  type: STRING_SCHEMA.valid('mobile').required(),
  brand: STRING_SCHEMA.required(),
  link: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  cta: STRING_SCHEMA.required(),
  duration: Joi.number().min(0).default(0),
  start: STRING_SCHEMA.isoDate().required(),
  expiry: STRING_SCHEMA.isoDate().required(),
  active: Joi.boolean().required(),
  advertiserEmails: Joi.array().items(Joi.string().email()).max(10).default([]),
  reportDelivery: STRING_SCHEMA.valid('none', 'live_link', 'csv').default('none'),
  reportFrequency: STRING_SCHEMA.valid('daily', 'weekly', 'monthly').default('weekly'),
  reportTimezone: STRING_SCHEMA.max(80).default('Africa/Lagos'),
  videoFile: Joi.object().required(),
  imageFile: Joi.object().required(),
})

export const upcomingAllGetSchema = {
  query: Joi.object({
    page: Joi.number().integer().min(1),
    limit: Joi.number().integer().min(1).max(100),
  }),
}

export const createContestantSchema = {
  body: Joi.object({
    liveId: MONGO_DB_OBJECT_ID_SCHEMA.required(),
    names: STRING_SCHEMA.required(),
    occupation: STRING_SCHEMA.required(),
    bio: STRING_SCHEMA.required(),
    contact: STRING_SCHEMA.required(),
  }),
}

export const sendPushNotificationSchema = {
  body: Joi.object({
    title: STRING_SCHEMA.required(),
    body: STRING_SCHEMA.required(),
    type: STRING_SCHEMA,
    metadata: Joi.alternatives().try(Joi.string(), Joi.object()),
    audience: STRING_SCHEMA.valid('all', 'selected').default('all'),
    selectedUserIds: Joi.alternatives().try(
      Joi.string(),
      Joi.array().items(MONGO_DB_OBJECT_ID_SCHEMA).max(500),
    ),
  }),
}

export const createHomeAdSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  link: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  start: STRING_SCHEMA.isoDate().required(),
  expiry: STRING_SCHEMA.isoDate().required(),
  active: Joi.boolean().required(),
  imageFile: Joi.object().required(),
})

export const updateAdSchema = Joi.object({
  title: STRING_SCHEMA.required(),
  type: STRING_SCHEMA.valid('mobile').required(),
  brand: STRING_SCHEMA.required(),
  link: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  cta: STRING_SCHEMA.required(),
  duration: Joi.number().min(0).default(0),
  start: STRING_SCHEMA.isoDate().required(),
  expiry: STRING_SCHEMA.isoDate().required(),
  active: Joi.boolean().required(),
  advertiserEmails: Joi.array().items(Joi.string().email()).max(10).default([]),
  reportDelivery: STRING_SCHEMA.valid('none', 'live_link', 'csv').default('none'),
  reportFrequency: STRING_SCHEMA.valid('daily', 'weekly', 'monthly').default('weekly'),
  reportTimezone: STRING_SCHEMA.max(80).default('Africa/Lagos'),
  videoFile: Joi.object().optional(),
  imageFile: Joi.object().optional(),
})
