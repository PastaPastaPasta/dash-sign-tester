import { hexToBytes } from '@noble/hashes/utils.js'
import { base64urlnopad } from '@scure/base'
import { describe, expect, it } from 'vitest'
import { EXPECTED, FAULTS, OUTCOMES, buildSignUri, outcomeOf } from './uri'

const NOW = 1_798_758_300_000
const vector = {
  transition:
    '060012da8c5025bda98d7aa169fcabdc07236bc7686346f76dd1008137fc7a5a1d3e01010100060002030101c506e6486ac65281fd872b56b9b61170a47f60056bb99c2e0e0a6ded4de4f881107375626d6974746564436861727465720021027b68c749e9f223a40fe727a548c55d88e8e024740a96940e8b394390b4b30be2412059349334ec9b6003180982cd1434bee9709a4fd3ed8095b946e8ba71c81b879705a6b4cde9a14e51ed0cd9b9f22f53e9c4ea16cdf4a1730caf2561196348768900000000',
  uri: 'dashpay://sign?v=2&n=t&exp=1798761600&st=BgAS2oxQJb2pjXqhafyr3Acja8doY0b3bdEAgTf8elodPgEBAQAGAAIDAQHFBuZIasZSgf2HK1a5thFwpH9gBWu5nC4OCm3tTeT4gRBzdWJtaXR0ZWRDaGFydGVyACECe2jHSenyI6QP5yelSMVdiOjgJHQKlpQOizlDkLSzC-JBIFk0kzTsm2ADGAmCzRQ0vulwmk_T7YCVuUbounHIG4eXBaa0zemhTlHtDNm58i9T6cTqFs30oXMMryVhGWNIdokAAAAA&app=64VKCEsdQnHvaKxVobZ2x4u93JJzuWi1SSDFdsCbVR9s&cb=https%3A%2F%2Fyap.pr%2Fmoderation-teams%2F%3Fcontract%3Dsocial',
}

describe('buildSignUri', () => {
  const transition = hexToBytes(vector.transition)
  const params = (uri: string) => new URL(uri).searchParams

  it("gives the DIP's own sign vector", () => {
    const { uri, expiresAt } = buildSignUri({
      transition,
      minutes: 55,
      now: NOW,
      appId: '64VKCEsdQnHvaKxVobZ2x4u93JJzuWi1SSDFdsCbVR9s',
      callbackUrl: 'https://yap.pr/moderation-teams/?contract=social',
    })
    expect(expiresAt).toBe(1798761600)
    expect(uri).toBe(vector.uri)
  })

  it('breaks exactly what a fault names', () => {
    const make = (fault: keyof typeof FAULTS) => params(buildSignUri({ transition, minutes: 55, now: NOW, fault }).uri)
    const good = make('none')
    const differs = (fault: keyof typeof FAULTS) => ['n', 'exp', 'st'].filter((name) => make(fault).get(name) !== good.get(name))
    expect(differs('expired')).toEqual(['exp'])
    expect(differs('toofar')).toEqual(['exp'])
    expect(differs('network')).toEqual(['n'])
    expect(differs('truncated')).toEqual(['st'])
    expect(differs('type')).toEqual(['st'])
    expect(Number(make('expired').get('exp'))).toBeLessThan(NOW / 1000)
    expect(Number(make('toofar').get('exp'))).toBeGreaterThan(NOW / 1000 + 3720)
    expect(base64urlnopad.decode(make('truncated').get('st')!)).toHaveLength(transition.length - 1)
    expect(transition[0]).toBe(6)
  })
})

describe('outcomes', () => {
  it('reads an unknown answer as a failure and knows every expected one', () => {
    expect(outcomeOf('something-new')).toBe(OUTCOMES.failed)
    expect(outcomeOf('constructor')).toBe(OUTCOMES.failed)
    for (const answer of Object.values(EXPECTED)) expect(OUTCOMES[answer]).toBeDefined()
  })
})
