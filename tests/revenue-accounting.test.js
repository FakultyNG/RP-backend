const mockSettings = {
  taxPercent: 5,
  appleStoreFeePercent: 30,
  googleStoreFeePercent: 15,
  reeplayPercent: 50,
  contentOwnerPercent: 35,
  distributorPercent: 15,
  effectiveAt: new Date('2026-12-04T00:00:00.000Z'),
}

jest.mock('../build/src/models/revenueSettings.model', () => ({
  RevenueSettingsModel: {
    findOneAndUpdate: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(mockSettings) })),
  },
}))

const { RevenueAccountingService } = require('../build/src/services/core/RevenueAccountingService')

describe('revenue accounting snapshots', () => {
  test('calculates Apple deductions and allocations without mixing gross and net', async () => {
    await expect(
      RevenueAccountingService.calculate({
        grossAmount: 10,
        provider: 'apple',
        pricingSource: 'store',
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        grossAmount: 10,
        taxAmount: 0.5,
        storeFeeAmount: 3,
        distributableAmount: 6.5,
        reeplayAmount: 3.25,
        contentOwnerAmount: 2.28,
        distributorAmount: 0.98,
        storeFeePercent: 30,
      }),
    )
  })

  test('requires stakeholder allocations to total exactly 100 percent', () => {
    expect(() =>
      RevenueAccountingService.validateSettings({
        taxPercent: 5,
        appleStoreFeePercent: 30,
        googleStoreFeePercent: 15,
        reeplayPercent: 40,
        contentOwnerPercent: 35,
        distributorPercent: 15,
      }),
    ).toThrow('must total 100')
  })
})
