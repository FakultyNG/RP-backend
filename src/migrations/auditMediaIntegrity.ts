import { EpisodeModel } from '../models/episodes.model'
import { VideoUploadModel } from '../models/videoupload.model'
import { VideoModel } from '../models/videos.model'
import { S3 } from '../services/aws/s3'
import { AwsUtils } from '../services/aws/utils'

type MediaIssue = {
  ownerType: 'vod' | 'episode'
  ownerId: string
  title: string
  field: string
  reason:
    | 'missing-reference'
    | 'missing-document'
    | 'missing-object'
    | 'no-playable-object'
    | 'legacy-bucket-object'
  key?: string
  sourceBucket?: string
}

type UploadRecord = {
  _id: { toString(): string }
  bucket: string
  key: string
  isTranscoded: boolean
  hlsKey?: string | null
  hlsStatus?: string | null
  resolutions: Array<{ key: string; resolution: string }>
}

const concurrentMap = async <T>(
  items: T[],
  concurrency: number,
  task: (item: T) => Promise<void>,
) => {
  let index = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index]
      index += 1
      await task(current)
    }
  })
  await Promise.all(workers)
}

const objectExists = async (key: string, bucket: string) => {
  try {
    return await S3.objectExists(key, bucket)
  } catch (error: any) {
    console.error('Media integrity HEAD failed', {
      bucket,
      key,
      error: error?.message ?? String(error),
    })
    return false
  }
}

/**
 * Read-only production audit for every poster and referenced video upload.
 * Enable for one deployment with RUN_MEDIA_INTEGRITY_AUDIT=true.
 */
export const auditMediaIntegrity = async () => {
  const [videos, episodes] = await Promise.all([
    VideoModel.find({}).select(
      'title portraitPhoto landscapePhoto cardPortraitPhoto videoUpload trailerUpload videoLink trailerLink isVideoReady isTrailerReady',
    ).lean(),
    EpisodeModel.find({}).select(
      'title videoUpload trailerUpload videoLink trailerLink isVideoReady isTrailerReady',
    ).lean(),
  ])

  const uploadIds = new Set<string>()
  for (const owner of [...videos, ...episodes]) {
    if (owner.videoUpload) uploadIds.add(owner.videoUpload.toString())
    if (owner.trailerUpload) uploadIds.add(owner.trailerUpload.toString())
  }

  const uploads = (await VideoUploadModel.find({ _id: { $in: [...uploadIds] } })
    .select('bucket key isTranscoded hlsKey hlsStatus resolutions')
    .lean()) as unknown as UploadRecord[]
  const uploadsById = new Map(uploads.map(upload => [upload._id.toString(), upload]))
  const issues: MediaIssue[] = []
  let checkedObjects = 0

  const checkPoster = async (
    owner: (typeof videos)[number],
    field: 'portraitPhoto' | 'landscapePhoto' | 'cardPortraitPhoto',
  ) => {
    const photo = owner[field]
    if (!photo) {
      if (field !== 'cardPortraitPhoto') {
        issues.push({
          ownerType: 'vod',
          ownerId: owner._id.toString(),
          title: owner.title,
          field,
          reason: 'missing-reference',
        })
      }
      return
    }

    const key = photo.Key
    const bucket = photo.Bucket
    if (!key || !bucket) {
      issues.push({
        ownerType: 'vod',
        ownerId: owner._id.toString(),
        title: owner.title,
        field,
        reason: 'missing-reference',
      })
      return
    }

    checkedObjects += 1
    if (!(await objectExists(key, AwsUtils.buckets.replayImages))) {
      const existsInDeclaredBucket =
        bucket !== AwsUtils.buckets.replayImages && (await objectExists(key, bucket))
      issues.push({
        ownerType: 'vod',
        ownerId: owner._id.toString(),
        title: owner.title,
        field,
        reason: existsInDeclaredBucket ? 'legacy-bucket-object' : 'missing-object',
        key,
        ...(existsInDeclaredBucket ? { sourceBucket: bucket } : {}),
      })
    }
  }

  const checkUpload = async ({
    ownerType,
    ownerId,
    title,
    field,
    uploadId,
  }: {
    ownerType: 'vod' | 'episode'
    ownerId: string
    title: string
    field: 'videoUpload' | 'trailerUpload'
    uploadId: unknown
  }) => {
    if (!uploadId) return
    const upload = uploadsById.get(String(uploadId))
    if (!upload) {
      issues.push({ ownerType, ownerId, title, field, reason: 'missing-document' })
      return
    }

    const candidates =
      upload.hlsStatus === 'ready' && upload.hlsKey
        ? [upload.hlsKey]
        : upload.resolutions.map(resolution => resolution.key).filter(Boolean)

    if (!candidates.length) {
      issues.push({ ownerType, ownerId, title, field, reason: 'no-playable-object' })
      return
    }

    let playable = false
    for (const key of candidates) {
      checkedObjects += 1
      if (await objectExists(key, AwsUtils.buckets.reeplay)) {
        playable = true
        break
      }
    }

    if (!playable) {
      let sourceBucket: string | undefined
      if (upload.bucket !== AwsUtils.buckets.reeplay) {
        for (const key of candidates) {
          if (await objectExists(key, upload.bucket)) {
            sourceBucket = upload.bucket
            break
          }
        }
      }
      issues.push({
        ownerType,
        ownerId,
        title,
        field,
        reason: sourceBucket ? 'legacy-bucket-object' : 'missing-object',
        key: candidates.join(','),
        ...(sourceBucket ? { sourceBucket } : {}),
      })
    }
  }

  await concurrentMap(videos, 8, async video => {
    await Promise.all([
      checkPoster(video, 'portraitPhoto'),
      checkPoster(video, 'landscapePhoto'),
      checkPoster(video, 'cardPortraitPhoto'),
      checkUpload({
        ownerType: 'vod',
        ownerId: video._id.toString(),
        title: video.title,
        field: 'videoUpload',
        uploadId: video.videoUpload,
      }),
      checkUpload({
        ownerType: 'vod',
        ownerId: video._id.toString(),
        title: video.title,
        field: 'trailerUpload',
        uploadId: video.trailerUpload,
      }),
    ])
  })

  await concurrentMap(episodes, 8, async episode => {
    await Promise.all([
      checkUpload({
        ownerType: 'episode',
        ownerId: episode._id.toString(),
        title: episode.title,
        field: 'videoUpload',
        uploadId: episode.videoUpload,
      }),
      checkUpload({
        ownerType: 'episode',
        ownerId: episode._id.toString(),
        title: episode.title,
        field: 'trailerUpload',
        uploadId: episode.trailerUpload,
      }),
    ])
  })

  const summary = {
    videos: videos.length,
    episodes: episodes.length,
    referencedUploads: uploadIds.size,
    checkedObjects,
    issueCount: issues.length,
    issues,
  }
  console.log('MEDIA_INTEGRITY_AUDIT', JSON.stringify(summary))
  return summary
}
