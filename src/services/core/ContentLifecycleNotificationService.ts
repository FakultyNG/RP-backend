import { NotificationAudience } from '../../notifications/notification'
import { AdminNotificationCategory, AdminNotificationCenterService } from './AdminNotificationCenterService'
import { NotificationService } from './NotificationService'
import type { Video } from '../../models/videos.model'

type ContentLifecycleNotification = {
  eventKey: string
  title: string
  description: string
  category: Exclude<AdminNotificationCategory, 'suggestions' | 'system'>
  route: string
  type: string
  audience: NotificationAudience
  metadata?: Record<string, unknown>
  photo?: { Bucket: string; Key: string }
}

export class ContentLifecycleNotificationService {
  /** Notify only after the VOD is actually playable and published. */
  static publishVodIfAvailable = async (video: Video) => {
    const hasTrailer = Boolean(video.trailerUpload || video.trailerLink)
    const mediaReady = video.isVideoReady === true && (!hasTrailer || video.isTrailerReady === true)
    const released = !video.releaseDate || video.releaseDate.getTime() <= Date.now()
    const unexpired = !video.expiryDate || video.expiryDate.getTime() > Date.now()

    if (!mediaReady || video.draft || !video.active || !released || !unexpired) return false

    await this.publish({
      eventKey: `vod:${video._id}:new-arrival`,
      title: 'New arrival',
      description: `${video.title} is now available`,
      category: 'new_arrivals',
      route: '/uploads',
      type: 'NEW_ARRIVAL',
      audience: 'new_arrivals',
      metadata: { contentId: video._id.toString(), contentType: 'vod' },
      photo: video.landscapePhoto,
    })
    return true
  }

  static publish = async (event: ContentLifecycleNotification) => {
    await Promise.all([
      AdminNotificationCenterService.publish({
        eventKey: event.eventKey,
        title: event.title,
        description: event.description,
        category: event.category,
        route: event.route,
        metadata: event.metadata,
      }),
      NotificationService.createAutomatedNotification({
        eventKey: event.eventKey,
        title: event.title,
        description: event.description,
        type: event.type,
        audience: event.audience,
        metadata: event.metadata,
        photo: event.photo,
      }),
    ])
  }
}
