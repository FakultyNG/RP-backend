import { schedule, ScheduledTask } from 'node-cron'
import { CronTaskHandlers } from './CronTaskHandlers'

export class CronTasks {
  private _nodeCronTasks: ScheduledTask[] = [
    schedule('*/10 * * * *', CronTaskHandlers.expireFeaturedContents),
    schedule('* * * * *', CronTaskHandlers.expireLiveEvents),
    schedule('* * * * *', CronTaskHandlers.deleteExpiredAds),
    schedule('*/15 * * * *', CronTaskHandlers.sendDueCampaignReports),
    schedule('*/10 * * * *', CronTaskHandlers.cleanupAbandonedMultipartUploads),
    schedule('* * * * *', CronTaskHandlers.updateVidUploadsResolutions),
    schedule('0 * * * *', CronTaskHandlers.handle24HourLiveEventPushReminder),
    schedule('0 * * * *', CronTaskHandlers.handleOneHourLiveEventPushReminder),
    schedule('*/2 * * * *', CronTaskHandlers.handle10MinutesLiveEventPushReminder),
    schedule('* * * * *', CronTaskHandlers.sendDueVodAvailabilityReminders),
  ]

  start() {
    this._nodeCronTasks.forEach(task => task.start())
  }

  stop() {
    this._nodeCronTasks.forEach(task => task.stop())
  }
}
