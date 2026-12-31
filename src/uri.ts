import { base64urlnopad } from '@scure/base'

export const MAX_MINUTES = 60

export const FAULTS = {
  none: 'None: a good request',
  expired: 'Expired a minute ago',
  toofar: 'Valid for too long (3 hours)',
  network: 'Made for mainnet',
  truncated: 'Cut off: the last byte is missing',
  type: 'Unknown kind of transition',
} as const
export type Fault = keyof typeof FAULTS

export interface SignUriInput {
  transition: Uint8Array
  minutes: number
  callbackUrl?: string
  appId?: string
  fault?: Fault
  now?: number
}

export function buildSignUri({ transition, minutes, callbackUrl, appId, fault = 'none', now = Date.now() }: SignUriInput) {
  const seconds = Math.floor(now / 1000)
  let expiresAt = seconds + Math.round(minutes * 60)
  if (fault === 'expired') expiresAt = seconds - 60
  if (fault === 'toofar') expiresAt = seconds + 3 * 3600
  let bytes = transition
  if (fault === 'truncated') bytes = transition.slice(0, -1)
  if (fault === 'type') {
    bytes = transition.slice()
    bytes[0] = 0xfa
  }
  let uri = `dashpay://sign?v=2&n=${fault === 'network' ? 'm' : 't'}&exp=${expiresAt}&st=${base64urlnopad.encode(bytes)}`
  if (appId) uri += `&app=${appId}`
  if (callbackUrl) uri += `&cb=${encodeURIComponent(callbackUrl)}`
  return { uri, expiresAt }
}

export const EXPECTED: Record<Exclude<Fault, 'none'>, string> = {
  expired: 'stale',
  toofar: 'stale',
  network: 'failed',
  truncated: 'invalid',
  type: 'unsupported',
}

export interface Outcome {
  tone: 'good' | 'neutral' | 'bad'
  title: string
  text: string
}

export const OUTCOMES: Record<string, Outcome> = {
  ok: { tone: 'good', title: 'Done', text: 'The wallet signed it, sent it and saw it confirmed on Platform.' },
  pending: { tone: 'neutral', title: 'Sent, no result yet', text: 'The wallet sent it but does not know the result. Open the same request again to check.' },
  declined: { tone: 'neutral', title: 'Declined', text: 'It was turned down in the wallet, so nothing was signed.' },
  stale: { tone: 'bad', title: 'Refused: out of date', text: 'The request expired, is valid for too long, or something else used its place first.' },
  unsupported: { tone: 'bad', title: 'Refused: not supported', text: 'The wallet does not know this kind of request.' },
  invalid: { tone: 'bad', title: 'Refused: not valid', text: 'The wallet could not accept the request as it was written.' },
  failed: { tone: 'bad', title: 'Failed', text: 'Wrong network or identity, no key that can sign it, or Platform refused it.' },
}

/** An app must read an answer it does not know as a failure. */
export const outcomeOf = (answer: string): Outcome => (Object.hasOwn(OUTCOMES, answer) ? OUTCOMES[answer] : OUTCOMES.failed)!
