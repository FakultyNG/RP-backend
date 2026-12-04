jest.mock('../build/src/env', () => ({
  __esModule: true,
  default: {
    GOOGLE_PLAY_PACKAGE_NAME: 'com.reeplayv2',
    GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64: '',
  },
}))

const {
  GooglePlayCatalogPricingService,
} = require('../build/src/services/core/GooglePlayCatalogPricingService')

describe('Google Play regional catalogue pricing', () => {
  test('reads a Nigerian price from a modern one-time product', () => {
    const result = GooglePlayCatalogPricingService.fromOneTimeProduct(
      {
        purchaseOptions: [
          {
            state: 'ACTIVE',
            buyOption: { legacyCompatible: true },
            regionalPricingAndAvailabilityConfigs: [
              {
                regionCode: 'NG',
                price: { currencyCode: 'NGN', units: '359', nanos: 0 },
              },
            ],
          },
        ],
      },
      'ng',
    )

    expect(result).toEqual({ amount: 359, currency: 'NGN', regionCode: 'NG' })
  })

  test('reads a Nigerian price from a legacy in-app product', () => {
    const result = GooglePlayCatalogPricingService.fromLegacyProduct(
      {
        prices: {
          NG: { priceMicros: '359000000', currency: 'NGN' },
        },
      },
      'NG',
    )

    expect(result).toEqual({ amount: 359, currency: 'NGN', regionCode: 'NG' })
  })
})
