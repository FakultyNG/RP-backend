const {
  CANONICAL_GENRES,
  getMissingCanonicalGenres,
} = require('../build/src/migrations/ensureCanonicalGenres')

describe('genre-only customer preferences', () => {
  test('ships a broad canonical genre catalogue for admin content forms', () => {
    expect(CANONICAL_GENRES).toEqual(
      expect.arrayContaining([
        'Action',
        'Comedy',
        'Drama',
        'Documentary',
        'Faith & Spirituality',
        'Science Fiction',
        'Thriller',
      ]),
    )
    expect(CANONICAL_GENRES).toHaveLength(20)
  })

  test('adds only missing genres without duplicating case variants', () => {
    expect(
      getMissingCanonicalGenres([
        { name: 'action', position: 1 },
        { name: 'Drama', position: 2 },
      ]),
    ).not.toEqual(expect.arrayContaining(['Action', 'Drama']))
  })
})
