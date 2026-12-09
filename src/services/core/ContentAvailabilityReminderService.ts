import { Types } from 'mongoose'
import { AdminNotificationModel } from '../../models/admin.notification.model'
import { ContentSubscribersModel, VOD_CONTENT_SUB } from '../../models/content.subscribers.model'
import { EpisodeModel } from '../../models/episodes.model'
import { SeasonModel } from '../../models/seasons.model'
import { UserNotificationModel } from '../../models/customer.notification.model'
import { SettingsModel } from '../../models/userSettings.model'
import { Video, VideoModel } from '../../models/videos.model'
import { Notification } from '../../notifications/notification'
import { MediaAccess } from '../media-access'

const CLAIM_TIMEOUT_MS = 10 * 60 * 1000
const BATCH_SIZE = 25

export class ContentAvailabilityReminderService {
  private static isPlayable = async (video: Video) => {
    if (video.type !== 'series') {
      return video.isVideoReady === true && video.isTrailerReady === true
    }

    const seasonIds = await SeasonModel.distinct('_id', { video: video._id })
    if (seasonIds.length === 0) return false

    return !!(await EpisodeModel.exists({
      season: { $in: seasonIds },
      isVideoReady: true,
      draft: { $ne: true },
    }))
  }

  private static createSubscriberInboxNotification = async (
    video: Video,
    userIds: Types.ObjectId[],
  ) => {
    const eventKey = `vod:${video._id}:availability-reminder`
    const title = 'Now available'
    const description = `${video.title} is now ready to watch on Reeplay.`
    const metadata = { contentId: video._id.toString(), contentType: 'vod' }

    const notification = await AdminNotificationModel.findOneAndUpdate(
      { eventKey },
      {
        $setOnInsert: {
          eventKey,
          title,
          description,
          type: 'CONTENT_AVAILABLE',
          metadata,
          photo: video.landscapePhoto,
        },
      },
      { upsert: true, new: true },
    )

    if (userIds.length > 0) {
      await UserNotificationModel.bulkWrite(
        userIds.map(user => ({
          updateOne: {
            filter: { adminNotification: notification._id, user },
            update: {
              $setOnInsert: {
                adminNotification: notification._id,
                user,
                publisher: 'Admin',
                hasSeen: false,
              },
            },
            upsert: true,
          },
        })),
      )
    }

    const tokens = await Notification.getUserTokens(userIds)
    await Notification.sendTokensPushNotification(tokens, {
      title,
      body: description,
      type: 'CONTENT_AVAILABLE',
      metadata,
      image: video.landscapePhoto?.Key
        ? MediaAccess.getImageAndSubtitleURL(video.landscapePhoto.Key)
        : undefined,
    })
  }

  private static deliver = async (video: Video) => {
    const now = new Date()
    const staleClaim = new Date(now.getTime() - CLAIM_TIMEOUT_MS)
    const claimed = await VideoModel.findOneAndUpdate(
      {
        _id: video._id,
        availabilityNotificationSentAt: { $exists: false },
        $or: [
          { availabilityNotificationProcessingAt: { $exists: false } },
          { availabilityNotificationProcessingAt: { $lte: staleClaim } },
        ],
      },
      { $set: { availabilityNotificationProcessingAt: now } },
      { new: true },
    )
    if (!claimed) return

    try {
      const subscribedUserIds = (await ContentSubscribersModel.distinct('user', {
        content: claimed._id,
        contentType: VOD_CONTENT_SUB,
      })) as Types.ObjectId[]

      // Notification preferences are a global push switch. Missing settings
      // retain the schema default (enabled); only an explicit false disables
      // the availability push for that subscriber.
      const disabledUserIds = new Set(
        (
          await SettingsModel.distinct('user_id', {
            user_id: { $in: subscribedUserIds },
            allow_notifications: false,
          })
        ).map(id => id.toString()),
      )
      const userIds = subscribedUserIds.filter(id => !disabledUserIds.has(id.toString()))

      await this.createSubscriberInboxNotification(claimed, userIds)

      await Promise.all([
        VideoModel.updateOne(
          { _id: claimed._id },
          {
            $set: {
              upcoming: false,
              availabilityNotificationSentAt: new Date(),
            },
            $unset: {
              availabilityNotificationProcessingAt: 1,
              availabilityNotificationLastError: 1,
            },
          },
        ),
        ContentSubscribersModel.deleteMany({
          content: claimed._id,
          contentType: VOD_CONTENT_SUB,
        }),
      ])
    } catch (error: any) {
      await VideoModel.updateOne(
        { _id: claimed._id },
        {
          $inc: { availabilityNotificationAttemptCount: 1 },
          $set: {
            availabilityNotificationLastError:
              error?.message ?? 'Content availability reminder failed',
          },
          $unset: { availabilityNotificationProcessingAt: 1 },
        },
      )
      throw error
    }
  }

  static processDueVods = async () => {
    const candidates = await VideoModel.find({
      active: true,
      draft: { $ne: true },
      upcoming: true,
      releaseDate: { $lte: new Date() },
      availabilityNotificationSentAt: { $exists: false },
    })
      .sort({ releaseDate: 1 })
      .limit(BATCH_SIZE)

    for (const video of candidates) {
      if (!(await this.isPlayable(video))) continue

      try {
        await this.deliver(video)
      } catch (error: any) {
        console.error(`VOD availability reminder failed for ${video._id}`, error?.message ?? error)
      }
    }
  }
}
