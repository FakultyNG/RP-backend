import { GenreEnumModel } from '../models/genreEnum.model'

export const CANONICAL_GENRES = [
  'Action',
  'Adventure',
  'Animation',
  'Biography',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Family',
  'Faith & Spirituality',
  'Fantasy',
  'History',
  'Horror',
  'Musical',
  'Mystery',
  'Romance',
  'Science Fiction',
  'Sports',
  'Thriller',
  'War',
] as const

type ExistingGenre = { name: string; position: number }

export const getMissingCanonicalGenres = (existing: ExistingGenre[]) => {
  const names = new Set(existing.map(item => item.name.trim().toLowerCase()))
  return CANONICAL_GENRES.filter(name => !names.has(name.toLowerCase()))
}

/**
 * Keep the admin-managed genre catalogue complete without renaming, deleting,
 * or reordering anything the editorial team already configured.
 */
export const ensureCanonicalGenres = async () => {
  const existing = await GenreEnumModel.find({}).select('name position').lean()
  const missing = getMissingCanonicalGenres(existing)
  if (missing.length === 0) return { inserted: 0 }

  let nextPosition = existing.reduce(
    (highest, item) => Math.max(highest, item.position),
    0,
  )

  await GenreEnumModel.insertMany(
    missing.map(name => ({ name, position: ++nextPosition })),
    { ordered: true },
  )

  return { inserted: missing.length }
}
