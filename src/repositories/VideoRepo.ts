import { Aggregate, FilterQuery, PipelineStage, Types } from 'mongoose'
import { Video, VideoModel, videoTypes } from '../models/videos.model'
import { skip } from '../utils/QueryParamsFeatures'
import { SeasonModel } from '../models/seasons.model'
import { AllVideoTypes } from '../utils/UploadMediaUtils'
import { MongoDBObjectId } from '../types/general'
import env from '../env'
import { MaybeSession } from '../utils/mongoDbSessionRunner'
import { StringOrObjectId } from '../types'
import { buildTitleRelevanceStage } from '../utils/SearchRelevance'
import { CategoryEnumModel } from '../models/categoryEnum.model'

export const toObjectId = (val: string) => new Types.ObjectId(val)

export type FetchVideosParams = {
  prevStages: PipelineStage[]
  sortStage?: PipelineStage.Sort
  excludePreReleased?: boolean
  excludeExpired?: boolean
  populateCasts?: boolean
  onlyReady?: boolean
  page: number
  limit: number
}

export type AddSeasonUtilAggrRes = {
  _id: string
  isMovieSeries: boolean
  totalPreviousSeasons: number
  totalEpisodesOfLastSeason: number
  movieExpiryDate: Date | null
}

type FetchByCategAndCastParams = {
  catId: string
  genreId: string
  page: number
  limit: number
}

export type AddEpisodeUtilAggrRes = {
  _id: string
  seasonTrailerLink: null
  previousEpisodeTrailerLink: string | null
  previousEpisodeVideoLink: string | null
  isLastEpisodeVideoReady: boolean
  isLastEpisodeTrailerReady: boolean
  totalPreviousEpisodes: number
}

type FetchSimilarByCastIdInput = {
  castId: string
  vodToExcludeId: unknown
  page: number
  limit: number
}

type FetchSimilarByGenreIdInput = {
  genreId: string
  vodToExcludeId: unknown
  page: number
  limit: number
}

type FetchLibraryParams = {
  page: number
  limit: number
  search?: string
  type?: (typeof videoTypes)[number]
  access?: 'free' | 'premium' | 'original'
  genreId?: string
  categoryId?: string
  sort?: 'recommended' | 'newest' | 'popular' | 'az'
  format?: 'standard' | 'vertical' | 'short-film'
}

type FetchRelatedInput = {
  vodId: string
  page: number
  limit: number
}

type ComputeTotalEngagementsInput = {
  session: MaybeSession
  id: StringOrObjectId
  property: 'likesCount' | 'commentsCount'
  by: number
}

export class VideoRepo {
  // Standard catalogue queries exclude both dedicated formats. They are
  // surfaced only through their explicit feeds (Verticals and Short Films).
  private static musicVideoScope = {
    type: { $ne: 'music-video' },
    format: { $nin: ['vertical', 'short-film'] },
  }

  private static categoryMusicVideoScope = async (categoryId: string) => {
    const category = await CategoryEnumModel.findById(categoryId).select('name').lean()
    const isMusicVideoCategory = /music/i.test(category?.name ?? '')
    return isMusicVideoCategory ? { type: 'music-video' } : this.musicVideoScope
  }

  private static contextualMusicVideoScope = async (vodId: unknown) => {
    if (typeof vodId !== 'string' || !Types.ObjectId.isValid(vodId)) {
      return this.musicVideoScope
    }
    const source = await VideoModel.findById(vodId).select('type').lean()
    return source?.type === 'music-video' ? { type: 'music-video' } : this.musicVideoScope
  }

  static computeEngagements = async ({
    session,
    id,
    property,
    by,
  }: ComputeTotalEngagementsInput) => {
    const update = await VideoModel.updateOne(
      { _id: id },
      [
        {
          $set: {
            [property]: { $add: [`$${property}`, by] },
          },
        },

        { $set: { engagements: { $add: ['$likesCount', '$commentsCount'] } } },
      ],
      { session },
    )

    return update
  }

  static addFeatured = (id: string, expiry: string) =>
    VideoModel.findByIdAndUpdate(id, {
      $set: {
        featured: true,
        featuredSource: 'manual',
        featuredAt: new Date(),
        feat_expiry: new Date(expiry),
      },
      $unset: { featuredScore: 1, autoFeaturedBlockedUntil: 1 },
    })

  static addVerticalFeatured = async (id: string, expiry: string, order?: number) => {
    const nextOrder = order ?? ((await VideoModel.findOne({ verticalFeatured: true }).sort({ verticalFeaturedOrder: -1 }).select('verticalFeaturedOrder').lean())?.verticalFeaturedOrder ?? 0) + 1
    return VideoModel.findOneAndUpdate(
      { _id: id, format: 'vertical' },
      {
        $set: {
          verticalFeatured: true,
          verticalFeaturedSource: 'manual',
          verticalFeaturedAt: new Date(),
          verticalFeaturedOrder: nextOrder,
          vertical_feat_expiry: new Date(expiry),
        },
      },
      { new: true },
    )
  }

  static totalVideosCountQuery = (filter: FilterQuery<Video> = {}) =>
    VideoModel.find(filter).countDocuments()

  static totalMovieSeriesCountQuery = () =>
    this.totalVideosCountQuery({ type: { $in: ['movie', 'series'] } })

  static totalMusicVideosCountQuery = () => this.totalVideosCountQuery({ type: 'music-video' })

  static totalSkitVideosCountQuery = () => this.totalVideosCountQuery({ type: 'skit' })

  static addSeasonUtilAggr = (videoId: string) => {
    const aggr = VideoModel.aggregate([
      { $match: { _id: toObjectId(videoId) } },

      {
        $lookup: {
          from: 'seasons',
          localField: '_id',
          foreignField: 'video',
          as: 'seasons',

          pipeline: [
            { $sort: { _id: -1 } },

            {
              $lookup: {
                from: 'episodes',
                localField: '_id',
                foreignField: 'season',
                as: 'episodes',
              },
            },
          ],
        },
      },

      {
        $project: {
          totalPreviousSeasons: { $size: '$seasons' },
          totalEpisodesOfLastSeason: { $size: { $ifNull: [{ $first: '$seasons.episodes' }, []] } },
          isMovieSeries: { $eq: ['$type', 'series'] },
          movieExpiryDate: { $ifNull: ['$expiryDate', null] },
        },
      },
    ])

    return aggr as Aggregate<(undefined | AddSeasonUtilAggrRes)[]>
  }

  static addEpisodeUtilAggr = async (seasonId: string) => {
    const aggr = await SeasonModel.aggregate([
      { $match: { _id: toObjectId(seasonId) } },

      {
        $lookup: {
          from: 'episodes',
          localField: '_id',
          foreignField: 'season',
          as: 'episodes',

          pipeline: [
            { $sort: { _id: -1 } },

            {
              $project: {
                isTrailerReady: true,
                trailerLink: true,
                videoLink: true,
                isVideoReady: true,
              },
            },
          ],
        },
      },

      {
        $project: {
          previousEpisodeTrailerLink: {
            $ifNull: [{ $first: '$episodes.trailerLink' }, null],
          },

          previousEpisodeVideoLink: {
            $ifNull: [{ $first: '$episodes.videoLink' }, null],
          },

          isLastEpisodeTrailerReady: {
            $ifNull: [{ $first: '$episodes.isTrailerReady' }, false],
          },

          isLastEpisodeVideoReady: {
            $ifNull: [{ $first: '$episodes.isVideoReady' }, false],
          },

          totalPreviousEpisodes: { $size: '$episodes' },
        },
      },
    ])

    return aggr as Array<AddEpisodeUtilAggrRes>
  }

  static fetchByIds = async (ids: MongoDBObjectId[], page = 1, limit = 2) => {
    return await this.fetchVideoAggr({
      prevStages: [
        {
          $match: { _id: { $in: ids } },
        },
      ],

      sortStage: { $sort: { _id: -1 } },
      page,
      limit,
    })
  }

  static fetchUpcoming = async (page = 1, limit = 10) => {
    return await this.fetchVideoAggr({
      prevStages: [
        {
          $match: {
            releaseDate: { $gt: new Date() },
            ...this.musicVideoScope,
          },
        },
      ],

      sortStage: { $sort: { releaseDate: 1 } },
      page,
      limit,
      excludePreReleased: false,
      excludeExpired: false,
    })
  }

  static fetchFromLatest = (page: number, limit: number) =>
    this.fetchVideoAggr({
      prevStages: [
        {
          $match: this.musicVideoScope,
        },
      ],

      sortStage: { $sort: { _id: -1 } },

      page,
      limit,
    })

  static fetchActiveUpcoming = async (page = 1, limit = 10) => {
    return await this.fetchVideoAggr({
      prevStages: [
        {
          $match: {
            releaseDate: { $gt: new Date() },
            active: true,
            ...this.musicVideoScope,
          },
        },
      ],

      excludePreReleased: false,
      sortStage: { $sort: { releaseDate: 1 } },
      page,
      limit,
    })
  }

  static searchVodContentByRegex = async (textReg: RegExp, page = 1, limit = 10) => {
    return await this.fetchVideoAggr({
      prevStages: [
        {
          $match: {
            $or: [
              { title: { $regex: textReg } },
              { description: { $regex: textReg } },
              { type: { $regex: textReg } },
            ],
          },
        },
        buildTitleRelevanceStage(textReg),
      ],

      sortStage: { $sort: { searchRelevance: 1, engagements: -1, createdAt: -1 } },
      page,
      limit,
    })
  }

  static fetchSeasonsAndEpisodes = async (
    videoId: string,
    page: number,
    limit: number,
    includeProcessing = false,
  ) => {
    const aggr = await SeasonModel.aggregate([
      {
        $match: { video: toObjectId(videoId) },
      },

      { $sort: { serial_number: 1 } },
      { $skip: skip(page, limit) },
      { $unset: '__v' },

      {
        $lookup: {
          from: 'episodes',
          localField: '_id',
          foreignField: 'season',
          as: 'episodes',
          pipeline: [
            ...(includeProcessing
              ? []
              : [
                  {
                    $match: {
                      isVideoReady: true,
                      draft: { $ne: true },
                    },
                  },
                ]),

            {
              $lookup: {
                from: 'video_uploads',
                // Resolve the exact uploads referenced by this episode. Looking
                // up by parentId can return an older, orphaned upload left
                // behind after a replacement and make playback nondeterministic.
                let: {
                  videoUploadId: '$videoUpload',
                  trailerUploadId: '$trailerUpload',
                },
                as: 'resolvedUploads',
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $or: [
                          { $eq: ['$_id', '$$videoUploadId'] },
                          { $eq: ['$_id', '$$trailerUploadId'] },
                        ],
                      },
                    },
                  },
                  {
                    $project: {
                      _id: true,
                      parentType: true,
                      resolutions: true,
                      hlsKey: true,
                      hlsStatus: true,
                      hlsError: true,
                    },
                  },
                ],
              },
            },

            {
              $set: {
                trailerUpload: {
                  $ifNull: [
                    {
                      $first: {
                        $filter: {
                          input: '$resolvedUploads',
                          as: 'upload',
                          cond: { $eq: ['$$upload._id', '$trailerUpload'] },
                        },
                      },
                    },
                    null,
                  ],
                },
                videoUpload: {
                  $ifNull: [
                    {
                      $first: {
                        $filter: {
                          input: '$resolvedUploads',
                          as: 'upload',
                          cond: { $eq: ['$$upload._id', '$videoUpload'] },
                        },
                      },
                    },
                    null,
                  ],
                },
              },
            },

            { $unset: 'resolvedUploads' },

            {
              $unset: includeProcessing ? ['__v'] : ['isVideoReady', 'isTrailerReady', '__v'],
            },
          ],
        },
      },
    ])

    return aggr
  }

  protected static _fetchVideoEnumProjectionStage: PipelineStage.Project = {
    $project: {
      __v: false,
      createdAt: false,
      updatedAt: false,
    },
  }

  static _excludePreleasedVODSMatchStage: PipelineStage.Match = {
    $match: { $expr: { $lte: ['$releaseDate', '$$NOW'] } },
  }

  static _excludeExpiredVODSMatchSage: PipelineStage.Match = {
    $match: { $expr: { $gt: ['$expiryDate', '$$NOW'] } },
  }

  static fetchVideoAggr = ({
    prevStages,
    sortStage = {
      $sort: { engagements: -1 },
    },
    page,
    limit,
    excludePreReleased = true,
    excludeExpired = true,
    populateCasts = false,
    onlyReady = true,
  }: FetchVideosParams) => {
    const readinessStages: PipelineStage[] = onlyReady
      ? [
          {
            $lookup: {
              from: 'seasons',
              localField: '_id',
              foreignField: 'video',
              as: '_readySeasons',
              pipeline: [{ $project: { _id: true } }],
            },
          },
          {
            $lookup: {
              from: 'episodes',
              localField: '_readySeasons._id',
              foreignField: 'season',
              as: '_readyEpisodes',
              pipeline: [
                { $match: { isVideoReady: true, draft: { $ne: true } } },
                { $limit: 1 },
                { $project: { _id: true } },
              ],
            },
          },
          {
            $match: {
              $or: [
                {
                  type: { $ne: 'series' },
                  draft: { $ne: true },
                  isVideoReady: true,
                  isTrailerReady: true,
                },
                { type: 'series', draft: { $ne: true }, '_readyEpisodes.0': { $exists: true } },
              ],
            },
          },
          { $unset: ['_readySeasons', '_readyEpisodes'] },
        ]
      : []

    const aggr = VideoModel.aggregate([
      ...(excludePreReleased ? [this._excludePreleasedVODSMatchStage] : []),
      ...(excludeExpired ? [this._excludeExpiredVODSMatchSage] : []),
      ...prevStages,

      ...readinessStages,

      {
        $set: {
          landscapePhoto: { $concat: [env.CDN_IMAGES_BASE_URL, '/', '$landscapePhoto.Key'] },
          portraitPhoto: { $concat: [env.CDN_IMAGES_BASE_URL, '/', '$portraitPhoto.Key'] },
          cardPortraitPhoto: {
            $cond: [
              { $ifNull: ['$cardPortraitPhoto.Key', false] },
              { $concat: [env.CDN_IMAGES_BASE_URL, '/', '$cardPortraitPhoto.Key'] },
              { $concat: [env.CDN_IMAGES_BASE_URL, '/', '$portraitPhoto.Key'] },
            ],
          },
          showCardDetails: { $ifNull: ['$showCardDetails', true] },
        },
      },

      sortStage,

      { $skip: skip(page, limit) },
      { $limit: limit },

      {
        $lookup: {
          from: 'video_uploads',
          let: {
            videoUploadId: '$videoUpload',
            trailerUploadId: '$trailerUpload',
          },
          as: 'resolvedUploads',
          pipeline: [
            {
              $match: {
                $expr: {
                  $or: [
                    { $eq: ['$_id', '$$videoUploadId'] },
                    { $eq: ['$_id', '$$trailerUploadId'] },
                  ],
                },
              },
            },
            {
              $project: {
                _id: true,
                parentType: true,
                resolutions: true,
                hlsKey: true,
                hlsStatus: true,
                hlsError: true,
              },
            },
          ],
        },
      },

      {
        $lookup: {
          from: 'genre_enums',
          foreignField: '_id',
          localField: 'genre',
          as: 'genre',
          pipeline: [this._fetchVideoEnumProjectionStage],
        },
      },

      {
        $lookup: {
          from: 'category_enums',
          foreignField: '_id',
          localField: 'category',
          as: 'category',
          pipeline: [this._fetchVideoEnumProjectionStage],
        },
      },

      {
        $set: {
          videoUpload: {
            $ifNull: [
              {
                $first: {
                  $filter: {
                    input: '$resolvedUploads',
                    as: 'upload',
                    cond: { $eq: ['$$upload._id', '$videoUpload'] },
                  },
                },
              },
              null,
            ],
          },
          trailerUpload: {
            $ifNull: [
              {
                $first: {
                  $filter: {
                    input: '$resolvedUploads',
                    as: 'upload',
                    cond: { $eq: ['$$upload._id', '$trailerUpload'] },
                  },
                },
              },
              null,
            ],
          },
        },
      },

      {
        $unset: [
          'updatedAt',
          '__v',
          'ratings',
          'isTrailerReady',
          'isVideoReady',
          'featuredPriority',
          'searchRelevance',
          'relatedGenreMatches',
          'relatedCategoryMatches',
          'relatedCastMatches',
          'relatedArtistMatch',
          'relatedScore',
          'resolvedUploads',
        ],
      },

      ...(populateCasts
        ? [
            {
              $lookup: {
                from: 'cast_enums',
                foreignField: '_id',
                localField: 'cast',
                as: 'cast',
                pipeline: [
                  {
                    $set: {
                      photoUrl: { $concat: [env.CDN_IMAGES_BASE_URL, '/', '$key'] },
                    },
                  },
                  { $unset: ['key', '__v', 'bucket'] },
                ],
              },
            },
          ]
        : []),
    ])

    return aggr as Aggregate<VodCardResponse[]>
  }

  static fetchSimilarByCastId = async ({
    castId,
    vodToExcludeId,
    page,
    limit,
  }: FetchSimilarByCastIdInput) => {
    const musicVideoScope = await this.contextualMusicVideoScope(vodToExcludeId)
    const match: PipelineStage.Match = {
      $match: { cast: toObjectId(castId), ...musicVideoScope },
    }

    if (typeof vodToExcludeId === 'string') {
      match.$match._id = { $ne: toObjectId(vodToExcludeId) }
    }

    return await this.fetchVideoAggr({
      prevStages: [match],
      page,
      limit,
      sortStage: { $sort: { _id: -1 } },
    })
  }

  static fetchSimilarByGenreId = async ({
    genreId,
    vodToExcludeId,
    page,
    limit,
  }: FetchSimilarByGenreIdInput) => {
    const musicVideoScope = await this.contextualMusicVideoScope(vodToExcludeId)
    const match: PipelineStage.Match = {
      $match: { genre: toObjectId(genreId), ...musicVideoScope },
    }

    if (typeof vodToExcludeId === 'string') {
      match.$match._id = { $ne: toObjectId(vodToExcludeId) }
    }

    return this.fetchVideoAggr({
      prevStages: [match],
      page,
      limit,
      sortStage: { $sort: { _id: -1 } },
    })
  }

  static fetchRelated = async ({ vodId, page, limit }: FetchRelatedInput) => {
    if (!Types.ObjectId.isValid(vodId)) return null

    const source = await VideoModel.findById(vodId)
      .select('type genre category cast artistName')
      .lean()

    if (source === null) return null

    const genreIds = source.genre ?? []
    const categoryIds = source.category ?? []
    const castIds = source.cast ?? []
    const normalizedArtist = source.artistName?.trim().toLowerCase() ?? ''

    const relatedStages = [
      {
        $match: {
          _id: { $ne: source._id },
          type: source.type,
          active: true,
        },
      },
      {
        $set: {
          relatedGenreMatches: {
            $size: {
              $setIntersection: [{ $ifNull: ['$genre', []] }, genreIds],
            },
          },
          relatedCategoryMatches: {
            $size: {
              $setIntersection: [{ $ifNull: ['$category', []] }, categoryIds],
            },
          },
          relatedCastMatches: {
            $size: {
              $setIntersection: [{ $ifNull: ['$cast', []] }, castIds],
            },
          },
          relatedArtistMatch: normalizedArtist
            ? {
                $cond: [
                  {
                    $eq: [{ $toLower: { $ifNull: ['$artistName', ''] } }, normalizedArtist],
                  },
                  1,
                  0,
                ],
              }
            : 0,
        },
      },
      {
        $set: {
          relatedScore: {
            $add: [
              { $multiply: ['$relatedGenreMatches', 5] },
              { $multiply: ['$relatedCategoryMatches', 3] },
              { $multiply: ['$relatedCastMatches', 4] },
              { $multiply: ['$relatedArtistMatch', 8] },
              { $multiply: [{ $ifNull: ['$averageRating', 0] }, 0.35] },
              { $log10: { $add: [{ $ifNull: ['$viewsCount', 0] }, 1] } },
              { $log10: { $add: [{ $ifNull: ['$engagements', 0] }, 1] } },
            ],
          },
        },
      },
    ] as PipelineStage[]

    return this.fetchVideoAggr({
      prevStages: relatedStages,
      page,
      limit,
      sortStage: {
        $sort: {
          relatedScore: -1,
          engagements: -1,
          viewsCount: -1,
          createdAt: -1,
          _id: -1,
        },
      },
    })
  }

  static fetchByCategory = async (catId: string, page: number, limit: number) => {
    const musicVideoScope = await this.categoryMusicVideoScope(catId)
    return await this.fetchVideoAggr({
      prevStages: [{ $match: { category: toObjectId(catId), ...musicVideoScope } }],
      page,
      limit,
      sortStage: { $sort: { _id: -1 } },
    })
  }

  static adminFetchByType = (params: FetchVideosParams) => this.fetchVideoAggr(params)

  static fetchById = async (id: string) => {
    return await this.fetchVideoAggr({
      prevStages: [{ $match: { _id: toObjectId(id) } }],
      page: 1,
      limit: 1,
    })
  }

  static fetchFeatured = async (page = 1, limit = 10) => {
    const now = new Date()
    return await this.fetchVideoAggr({
      prevStages: [
        {
          $match: {
            featured: true,
            format: { $ne: 'vertical' },
            $or: [{ feat_expiry: { $exists: false } }, { feat_expiry: { $gt: now } }],
          },
        },
        {
          $set: {
            featuredPriority: { $cond: [{ $eq: ['$featuredSource', 'automatic'] }, 0, 1] },
          },
        },
      ],
      sortStage: { $sort: { featuredPriority: -1, featuredScore: -1, engagements: -1 } },
      page,
      limit,
    })
  }

  static fetchVerticalFeatured = async (page = 1, limit = 5) => {
    const now = new Date()
    const manual = await this.fetchVideoAggr({
      prevStages: [{
        $match: {
          verticalFeatured: true,
          format: 'vertical',
          $or: [{ vertical_feat_expiry: { $exists: false } }, { vertical_feat_expiry: { $gt: now } }],
        },
      }],
      sortStage: { $sort: { verticalFeaturedOrder: 1, verticalFeaturedAt: 1, _id: 1 } },
      page,
      limit,
    })
    if (manual.length >= limit) return manual

    const excludedIds = manual.map(item => item._id)
    const recent = await this.fetchVideoAggr({
      prevStages: [{
        $match: {
          _id: { $nin: excludedIds },
          active: true,
          type: 'series',
          format: 'vertical',
          releaseDate: { $gte: new Date(now.getTime() - 3 * 86_400_000), $lte: now },
        },
      }],
      sortStage: { $sort: { releaseDate: -1, _id: -1 } },
      page: 1,
      limit,
    })
    const rankedIds = [...excludedIds, ...recent.map(item => item._id)]
    if (manual.length + recent.length >= limit) return [...manual, ...recent].slice(0, limit)

    const engaged = await this.fetchVideoAggr({
      prevStages: [{
        $match: {
          _id: { $nin: rankedIds },
          active: true,
          type: 'series',
          format: 'vertical',
        },
      }],
      sortStage: { $sort: { engagements: -1, viewsCount: -1, releaseDate: -1, _id: -1 } },
      page: 1,
      limit,
    })
    return [...manual, ...recent, ...engaged].slice((page - 1) * limit, page * limit)
  }

  static fetchTopTen = async (videoIds: string[], includeIneligible = false) => {
    const ids = videoIds.slice(0, 10).map(toObjectId)
    if (ids.length === 0) return []

    return this.fetchVideoAggr({
      prevStages: [
        {
          $match: {
            _id: { $in: ids },
            ...(includeIneligible ? {} : { active: true }),
            ...(includeIneligible ? {} : this.musicVideoScope),
          },
        },
        { $set: { topTenRank: { $add: [{ $indexOfArray: [ids, '$_id'] }, 1] } } },
      ],
      sortStage: { $sort: { topTenRank: 1 } },
      excludePreReleased: !includeIneligible,
      excludeExpired: !includeIneligible,
      onlyReady: !includeIneligible,
      page: 1,
      limit: 10,
    })
  }

  static fetchTopTenCandidates = async (limit = 10) =>
    this.fetchVideoAggr({
      prevStages: [{ $match: { active: true, ...this.musicVideoScope } }],
      sortStage: {
        $sort: {
          engagements: -1,
          viewsCount: -1,
          averageRating: -1,
          createdAt: -1,
        },
      },
      page: 1,
      limit,
    })

  static adminFetchFeatured = async (page = 1, limit = 50) => {
    const now = new Date()
    return await this.fetchVideoAggr({
      prevStages: [
        {
          $match: {
            featured: true,
            format: { $ne: 'vertical' },
            $or: [{ feat_expiry: { $exists: false } }, { feat_expiry: { $gt: now } }],
          },
        },
      ],
      sortStage: { $sort: { feat_expiry: -1, _id: -1 } },
      excludePreReleased: false,
      excludeExpired: false,
      onlyReady: false,
      page,
      limit,
    })
  }

  static adminFetchVerticalFeatured = async (page = 1, limit = 50) => {
    const now = new Date()
    return this.fetchVideoAggr({
      prevStages: [{
        $match: {
          verticalFeatured: true,
          format: 'vertical',
          $or: [{ vertical_feat_expiry: { $exists: false } }, { vertical_feat_expiry: { $gt: now } }],
        },
      }],
      sortStage: { $sort: { verticalFeaturedOrder: 1, verticalFeaturedAt: 1, _id: 1 } },
      excludePreReleased: false,
      excludeExpired: false,
      onlyReady: false,
      page,
      limit,
    })
  }

  static fetchMostEngaged = (page = 1, limit = 5) => {
    return this.fetchVideoAggr({
      prevStages: [{ $match: this.musicVideoScope }],
      // sortStage: { $sort: { engagements: -1 } },
      page,
      limit,
    })
  }
  static fetchPersonalizedCandidates = (limit = 100) => {
    return this.fetchVideoAggr({
      prevStages: [{ $match: { active: true, ...this.musicVideoScope } }],
      sortStage: { $sort: { engagements: -1, viewsCount: -1, createdAt: -1 } },
      page: 1,
      limit: Math.min(Math.max(limit, 20), 100),
    })
  }
  static fetchRandom = (limit = 3) => {
    return this.fetchVideoAggr({
      prevStages: [{ $match: this.musicVideoScope }, { $sample: { size: limit * 2 } }],
      // sortStage: { $sort: { engagements: -1 } },
      page: 1,
      limit,
    })
  }

  static fetchByCategAndCast = async ({
    catId,
    genreId,
    page,
    limit,
  }: FetchByCategAndCastParams) => {
    const musicVideoScope = await this.categoryMusicVideoScope(catId)
    return this.fetchVideoAggr({
      prevStages: [
        {
          $match: {
            category: toObjectId(catId),
            genre: toObjectId(genreId),
            ...musicVideoScope,
          },
        },
      ],

      page,
      limit,
      sortStage: { $sort: { _id: -1 } },
    })
  }

  static fetchLibrary = ({
    page,
    limit,
    search,
    type,
    access,
    genreId,
    categoryId,
    sort = 'recommended',
    format,
  }: FetchLibraryParams) => {
    const match: Record<string, unknown> = {
      active: true,
      // `upcoming` is an editorial marker. A title must automatically rejoin
      // the catalogue once its release instant passes even if that marker has
      // not yet been cleared by an admin.
      $or: [{ upcoming: { $ne: true } }, { releaseDate: { $lte: new Date() } }],
    }
    match.type = type ?? { $ne: 'music-video' }
    // Verticals have their own feed and must not leak into Home/Library's
    // normal catalogue. They are included only when explicitly requested.
    match.format = format ?? { $nin: ['vertical', 'short-film'] }
    if (search)
      match.title = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' }
    if (genreId) match.genre = toObjectId(genreId)
    if (categoryId) match.category = toObjectId(categoryId)
    if (access === 'original') match.isReeplayOriginal = true
    if (access === 'free' || access === 'premium') match.vidClass = access

    const sortStage: PipelineStage.Sort = {
      $sort:
        sort === 'newest'
          ? { releaseDate: -1, _id: -1 }
          : sort === 'popular'
            ? { viewsCount: -1, engagements: -1, _id: -1 }
            : sort === 'az'
              ? { title: 1, _id: 1 }
              : { engagements: -1, viewsCount: -1, _id: -1 },
    }

    return this.fetchVideoAggr({
      prevStages: [{ $match: match }],
      sortStage,
      page,
      limit,
    })
  }
}

export interface VodCardResponse {
  _id: string
  adminId: string
  title: string
  type: string
  videoUpload?: VideoUpload
  trailerUpload?: VideoUpload
  primaryColor: string
  vidClass: string
  pg: string
  genre: any[]
  category: any[]
  cast: any[]
  releaseDate: string
  expiryDate: string
  likes: any[]
  runtime: string
  defaultRating: number
  featured: boolean
  upcoming: boolean
  upcomingSubscribers: any[]
  videoLink: null | string
  trailerLink: null | string
  artistName: string
  active: boolean
  showViews: boolean
  landscapePhoto: string
  portraitPhoto: string
  cardPortraitPhoto: string
  showCardDetails: boolean
  createdAt: string
  viewsCount: number
  averageRating: number
}

export interface VideoUpload {
  _id: string
  resolutions: Resolution[]
  hlsKey?: string | null
  hlsStatus?: 'pending' | 'processing' | 'ready' | 'failed'
  hlsError?: string | null
}

interface Resolution {
  resolution: string
  key: string
}
