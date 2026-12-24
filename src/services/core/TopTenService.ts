import {Types} from 'mongoose'
import {TopTenModel} from '../../models/topTen.model'
import {VideoModel} from '../../models/videos.model'
import {VideoRepo} from '../../repositories/VideoRepo'
import {LoggedInUser} from '../../types'
import {filterGuestVods} from '../../utils/guestAccess'
import {MovieMediaSourcesUtils} from '../../utils/MovieMediaSourcesUtils'
import {OperationalError} from '../../utils/OperationalError'

export const TOP_TEN_LIMIT = 10

type TopTenAvailabilityStatus = 'available' | 'processing' | 'unavailable'

type TopTenAvailability = {
  availabilityStatus: TopTenAvailabilityStatus
  availabilityReason: string
  availableOnHome: boolean
}

export const normalizeTopTenVideoIds = (videoIds: unknown): string[] => {
  if (!Array.isArray(videoIds)) {
    throw new OperationalError('videoIds must be an array', 400)
  }
  if (videoIds.length > TOP_TEN_LIMIT) {
    throw new OperationalError('Top 10 cannot contain more than 10 titles', 409)
  }

  const normalized = videoIds.map(id => String(id))
  if (normalized.some(id => !Types.ObjectId.isValid(id))) {
    throw new OperationalError('Top 10 contains an invalid title id', 400)
  }
  if (new Set(normalized).size !== normalized.length) {
    throw new OperationalError('A title can only appear once in Top 10', 409)
  }
  return normalized
}

export class TopTenService {
  private static async configuredIds() {
    const config = await TopTenModel.findOne({key: 'home'}).select('videoIds').lean()
    return (config?.videoIds ?? []).map(id => id.toString()).slice(0, TOP_TEN_LIMIT)
  }

  private static async reconcileIds(configuredIds: string[]) {
    if (configuredIds.length === 0) return configuredIds

    const publicVods = await VideoRepo.fetchTopTen(configuredIds)
    const eligibleIds = publicVods.map(video => video._id.toString())
    const candidates = await VideoRepo.fetchTopTenCandidates(50)
    const replacementIds = candidates
      .map(candidate => candidate._id.toString())
      .filter(id => !eligibleIds.includes(id))
    const reconciledIds = [...eligibleIds, ...replacementIds].slice(0, TOP_TEN_LIMIT)

    if (reconciledIds.join(',') !== configuredIds.join(',')) {
      await TopTenModel.findOneAndUpdate(
        {key: 'home'},
        {$set: {videoIds: reconciledIds}},
        {upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true},
      )
    }

    return reconciledIds.length > 0 ? reconciledIds : configuredIds
  }

  static async getPublic(currentUser: LoggedInUser) {
    const ids = await this.reconcileIds(await this.configuredIds())
    if (ids.length === 0) return []
    const vods = await VideoRepo.fetchTopTen(ids)
    return MovieMediaSourcesUtils.resolveMediaSources(
      filterGuestVods(vods, currentUser),
      currentUser.videoQuality,
    )
  }

  static async getAdmin() {
    const configuredIds = await this.configuredIds()
    if (configuredIds.length === 0) return []

    // Keep the editorial list useful when a title later becomes inactive,
    // expires, or fails processing. Public Top 10 uses the same eligibility
    // query, so these are exactly the titles that can appear on Home.
    const ids = await this.reconcileIds(configuredIds)
    const publicVods = await VideoRepo.fetchTopTen(ids)
    const eligibleIds = publicVods.map(video => video._id.toString())
    const vods = await VideoRepo.fetchTopTen(ids, true)
    const rawVideos = await VideoModel.find({_id: {$in: ids}})
      .select('active releaseDate expiryDate isVideoReady isTrailerReady type draft')
      .lean()
    const rawById = new Map(rawVideos.map(video => [video._id.toString(), video]))
    const publicIdSet = new Set(eligibleIds)
    const now = new Date()

    const resolved = await MovieMediaSourcesUtils.resolveMediaSources(vods, '720p') as Array<{
      _id: {toString(): string}
      [key: string]: unknown
    }>
    return resolved.map(video => {
      const raw = rawById.get(video._id.toString())
      let availability: TopTenAvailability = {
        availabilityStatus: 'available',
        availabilityReason: 'Available on Home',
        availableOnHome: publicIdSet.has(video._id.toString()),
      }

      if (!publicIdSet.has(video._id.toString()) && raw) {
        const released = raw.releaseDate == null || raw.releaseDate <= now
        const unexpired = raw.expiryDate == null || raw.expiryDate > now
        const ready = raw.type === 'series' ||
          (raw.isVideoReady === true && raw.isTrailerReady === true)

        availability = {
          availabilityStatus: ready ? 'unavailable' : 'processing',
          availabilityReason: !raw.active
            ? 'Inactive'
            : !released
              ? 'Scheduled for release'
              : !unexpired
                ? 'Expired'
                : raw.draft === true
                  ? 'Draft'
                  : raw.type === 'series'
                    ? 'No ready episode is available'
                    : !raw.isVideoReady
                      ? 'Main video is still processing'
                      : 'Trailer is still processing',
          availableOnHome: false,
        }
      }

      return {...video, ...availability}
    })
  }

  static async replace(videoIds: unknown) {
    const normalized = normalizeTopTenVideoIds(videoIds)
    const now = new Date()

    if (normalized.length > 0) {
      const videos = await VideoModel.find({_id: {$in: normalized}})
        .select('title type active releaseDate expiryDate isVideoReady isTrailerReady')
        .lean()

      if (videos.length !== normalized.length) {
        throw new OperationalError('One or more selected titles no longer exist', 404)
      }

      const unavailable = videos.filter(video => {
        const released = video.releaseDate != null && video.releaseDate <= now
        const unexpired = video.expiryDate != null && video.expiryDate > now
        const ready =
          video.type === 'series' || (video.isVideoReady === true && video.isTrailerReady === true)
        return video.active !== true || !released || !unexpired || !ready
      })

      if (unavailable.length > 0) {
        throw new OperationalError(
          `Top 10 only accepts active, released, unexpired and ready titles: ${unavailable
            .map(video => video.title)
            .join(', ')}`,
          409,
        )
      }
    }

    await TopTenModel.findOneAndUpdate(
      {key: 'home'},
      {$set: {videoIds: normalized}},
      {upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true},
    )
    return this.getAdmin()
  }

  static async autoRank() {
    const candidates = await VideoRepo.fetchTopTenCandidates(TOP_TEN_LIMIT)
    return this.replace(candidates.map(candidate => candidate._id.toString()))
  }
}
