import jwt from 'jsonwebtoken'
import path from 'node:path'
import env from '../env'
import { S3 } from './aws/s3'
import { OperationalError } from '../utils/OperationalError'

type HlsPlaybackToken = {
  scope: 'railway-hls'
  key: string
}

type VideoPlaybackToken = {
  scope: 'railway-video'
  key: string
}

export class MediaAccess {
  static getImageAndSubtitleURL = (key: string) => `${env.CDN_IMAGES_BASE_URL}/${key}`

  static getSubtitleURL = (key: string) =>
    `${env.PUBLIC_MEDIA_ORIGIN}/media/subtitles/${encodeURIComponent(key)}`

  // Kept under the existing method name so API response contracts do not
  // change. Legacy MP4s are read from the Railway S3 bucket rather than the
  // retired CloudFront origin.
  static getSignedVideoURL = (key: string) => {
    const token = jwt.sign(
      { scope: 'railway-video', key } satisfies VideoPlaybackToken,
      env.JWT_SECRET,
      // Playback URLs are intentionally short-lived. The client obtains a
      // fresh URL from /video-source whenever playback starts or recovers.
      { expiresIn: '2h' },
    )
    return `${env.PUBLIC_MEDIA_ORIGIN}/media/video/${encodeURIComponent(token)}`
  }

  static getVideoPlaybackKey = (token: string) => {
    let payload: string | jwt.JwtPayload
    try {
      payload = jwt.verify(token, env.JWT_SECRET)
    } catch {
      throw new OperationalError('Video playback link is invalid or expired', 401)
    }

    if (
      typeof payload === 'string' ||
      payload.scope !== 'railway-video' ||
      typeof payload.key !== 'string' ||
      !payload.key ||
      path.posix.isAbsolute(payload.key) ||
      path.posix.normalize(payload.key).startsWith('../')
    ) {
      throw new OperationalError('Invalid video playback link', 401)
    }

    return payload.key
  }

  private static createHlsToken = (key: string) =>
    jwt.sign({ scope: 'railway-hls', key } satisfies HlsPlaybackToken, env.JWT_SECRET, {
      expiresIn: '2h',
    })

  static getHlsPlaybackURL = (key: string) => {
    const token = this.createHlsToken(key)
    return `${env.PUBLIC_MEDIA_ORIGIN}/media/hls/${encodeURIComponent(token)}`
  }

  /**
   * Confirms that an HLS output is actually playable, rather than merely
   * confirming that MediaConvert created master.m3u8. A master playlist can
   * exist briefly before its rendition playlist and media segments are
   * available, and publishing during that window produces an endless player
   * spinner.
   */
  static validateHlsOutput = async (masterKey: string) => {
    const readManifest = async (key: string) => {
      const object = await S3.getVideoObject(key)
      if (!object.Body) throw new Error(`HLS object has no body: ${key}`)
      return object.Body.transformToString()
    }

    try {
      const master = await readManifest(masterKey)
      const parentDirectory = path.posix.dirname(masterKey)
      const childManifest = master
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line && !line.startsWith('#'))

      if (!childManifest) return { ready: false, reason: 'master playlist has no rendition' }

      const childKey = path.posix.normalize(path.posix.join(parentDirectory, childManifest))
      if (!childKey.startsWith('railway-hls/') || !childKey.toLowerCase().endsWith('.m3u8')) {
        return { ready: false, reason: 'master playlist has an invalid rendition path' }
      }

      const rendition = await readManifest(childKey)
      const segment = rendition
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line && !line.startsWith('#'))

      if (!segment) return { ready: false, reason: 'rendition playlist has no media segment' }

      const segmentKey = path.posix.normalize(path.posix.join(path.posix.dirname(childKey), segment))
      if (!segmentKey.startsWith('railway-hls/')) {
        return { ready: false, reason: 'rendition playlist has an invalid segment path' }
      }

      if (!(await S3.objectExists(segmentKey))) {
        return { ready: false, reason: 'first media segment is missing' }
      }

      return { ready: true as const, reason: null }
    } catch (error: any) {
      return { ready: false, reason: error?.message ?? 'HLS output is not readable' }
    }
  }

  private static verifyHlsToken = (token: string): HlsPlaybackToken => {
    let payload: string | jwt.JwtPayload
    try {
      payload = jwt.verify(token, env.JWT_SECRET)
    } catch {
      throw new OperationalError('HLS playback link is invalid or expired', 401)
    }

    if (
      typeof payload === 'string' ||
      payload.scope !== 'railway-hls' ||
      typeof payload.key !== 'string' ||
      !payload.key.startsWith('railway-hls/')
    ) {
      throw new OperationalError('Invalid HLS playback link', 401)
    }

    return { scope: 'railway-hls', key: payload.key }
  }

  static getHlsManifest = async (token: string) => {
    const { key } = this.verifyHlsToken(token)
    const object = await S3.getVideoObject(key)

    if (!object.Body) {
      throw new OperationalError('HLS manifest not found', 404)
    }

    const manifest = await object.Body.transformToString()
    const parentDirectory = path.posix.dirname(key)

    const rewrittenLines = await Promise.all(
      manifest.split(/\r?\n/).map(async line => {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) return line

        const childKey = path.posix.normalize(path.posix.join(parentDirectory, trimmed))
        if (!childKey.startsWith('railway-hls/')) {
          throw new OperationalError('Invalid HLS child path', 500)
        }

        // Keep every client-visible HLS URL on Reeplay's branded media origin.
        // The video endpoint supports byte ranges, so it can safely proxy HLS
        // segments without exposing an S3 hostname or signed AWS query string.
        return childKey.toLowerCase().includes('.m3u8')
          ? this.getHlsPlaybackURL(childKey)
          : this.getSignedVideoURL(childKey)
      }),
    )

    const rewritten = rewrittenLines.join('\n')

    return rewritten
  }
}
