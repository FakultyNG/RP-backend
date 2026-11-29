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
})
