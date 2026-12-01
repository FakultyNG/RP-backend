const fs = require('node:fs')
const path = require('node:path')

describe('episode media identity', () => {
  test('season playback resolves the episode explicit upload references', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'repositories', 'VideoRepo.ts'),
      'utf8',
    )

    expect(source).toContain("videoUploadId: '$videoUpload'")
    expect(source).toContain("trailerUploadId: '$trailerUpload'")
    expect(source).toContain("cond: { $eq: ['$$upload._id', '$videoUpload'] }")
    expect(source).toContain("cond: { $eq: ['$$upload._id', '$trailerUpload'] }")
    const seriesLookup = source.slice(
      source.indexOf('static fetchSeasonsAndEpisodes'),
      source.indexOf('protected static _fetchVideoEnumProjectionStage'),
    )
    expect(seriesLookup).not.toContain("foreignField: 'parentId'")
  })

  test('VOD cards and trailers resolve explicit upload references too', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'repositories', 'VideoRepo.ts'),
      'utf8',
    )
    const vodLookup = source.slice(
      source.indexOf('static fetchVideoAggr'),
      source.indexOf('static fetchSimilarByCastId'),
    )

    expect(vodLookup).toContain("videoUploadId: '$videoUpload'")
    expect(vodLookup).toContain("trailerUploadId: '$trailerUpload'")
    expect(vodLookup).not.toContain("foreignField: 'parentId'")
  })

  test('mobile playback can refresh an exact episode source with season access', () => {
    const source = fs.readFileSync(
      path.join(
        __dirname,
        '..',
        'src',
        'controllers',
        'common',
        'shared.controller.ts',
      ),
      'utf8',
    )
    const videoSourceHandler = source.slice(
      source.indexOf('static fetchVideoSource'),
      source.indexOf('static fetchDownloadSource'),
    )

    expect(videoSourceHandler).toContain("req.params.type === 'episode'")
    expect(videoSourceHandler).toContain('EpisodeModel.findById(req.params.videoId)')
    expect(videoSourceHandler).toContain(
      'VideoUploadModel.findById(episode.videoUpload)',
    )
    expect(videoSourceHandler).toContain("contentType: 'season'")
    expect(videoSourceHandler).toContain('contentId: season._id.toString()')
    expect(videoSourceHandler).toContain(
      'VideoUploadModel.findById(videoDocument.videoUpload)',
    )
    expect(videoSourceHandler).toContain(
      'VideoUploadModel.findById(videoDocument.trailerUpload)',
    )
    expect(videoSourceHandler).not.toContain(
      'VideoUploadRepo.findByParentId(videoDocument._id)',
    )
  })

  test('episode downloads use the season entitlement instead of the parent VOD', () => {
    const source = fs.readFileSync(
      path.join(
        __dirname,
        '..',
        'src',
        'controllers',
        'common',
        'shared.controller.ts',
      ),
      'utf8',
    )
    const downloadSourceHandler = source.slice(
      source.indexOf('static fetchDownloadSource'),
      source.indexOf('static fetchCastsByVideoId'),
    )

    expect(downloadSourceHandler).toContain('seasonId = season?._id.toString()')
    expect(downloadSourceHandler).toContain(
      "contentType: seasonId ? 'season' : 'vod'",
    )
  })
})
