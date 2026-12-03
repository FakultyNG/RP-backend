const mockGenreCount = jest.fn()
const mockSettingsSelect = jest.fn()
const mockSettingsUpdate = jest.fn(() => ({ select: mockSettingsSelect }))

jest.mock('../build/src/models/genreEnum.model', () => ({
  GenreEnumModel: { countDocuments: mockGenreCount },
}))

jest.mock('../build/src/models/userSettings.model', () => ({
  SettingsModel: { findOneAndUpdate: mockSettingsUpdate },
}))

jest.mock('../build/src/models/users.model', () => ({
  UserModel: { findByIdAndUpdate: jest.fn() },
}))

jest.mock('../build/src/utils/denyGuestUser', () => ({
  denyGuestUser: jest.fn(),
}))

const { CustomerSettingsService } = require('../build/src/services/core/CustomerSettingsService')

describe('customer genre interests', () => {
  const genreId = '64b000000000000000000001'
  const retiredCategoryId = '64b000000000000000000002'

  beforeEach(() => {
    jest.clearAllMocks()
    mockGenreCount.mockResolvedValue(1)
    mockSettingsSelect.mockResolvedValue({
      interest_genres: [genreId],
      interest_categories: [],
    })
  })

  test('persists genres and clears retired category selections', async () => {
    const response = await CustomerSettingsService.replaceInterests(
      { _id: '64b000000000000000000010', role: 'customer' },
      { genreIds: [genreId], categoryIds: [retiredCategoryId] },
    )

    expect(mockGenreCount).toHaveBeenCalledTimes(1)
    expect(mockSettingsUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        $set: expect.objectContaining({
          interest_genres: [genreId],
          interest_categories: [],
        }),
      }),
      expect.objectContaining({ upsert: true, new: true }),
    )
    expect(response).toEqual({ genreIds: [genreId], categoryIds: [] })
  })
})
