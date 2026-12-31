import { base58 } from '@scure/base'

export const CREDITS_PER_DASH = 100_000_000_000n

export interface IdentityKey {
  id: number
  purpose: string
  level: string
  budget?: bigint
  expiresAt?: bigint
  disabled: boolean
}

export interface IdentityInfo {
  id: string
  name?: string
  balance: bigint
  revision: bigint
  keys: IdentityKey[]
}

export type KeyKind = 'limited' | 'unlimited' | 'critical'

export type Ask =
  | { kind: 'transfer'; to: string; amount: bigint }
  | { kind: 'withdraw'; address: string; amount: bigint; coreFeeRate: number }
  | { kind: 'addKey'; keyKind: KeyKind; budget: bigint; days: number }
  | { kind: 'limits'; keyId: number; addBudget?: bigint; addDays?: number }
  | { kind: 'disableKey'; keyId: number }
  | { kind: 'document' }

export class InputError extends Error {}

export function parseDash(text: string): bigint {
  const match = /^(\d{0,8})(?:[.,](\d{1,11}))?$/.exec(text.trim())
  if (!match || (!match[1] && !match[2])) throw new InputError('Enter an amount in DASH, such as 0.001.')
  const credits = BigInt(match[1] || '0') * CREDITS_PER_DASH + BigInt((match[2] ?? '').padEnd(11, '0'))
  if (credits === 0n) throw new InputError('Enter an amount above zero.')
  return credits
}

export function formatDash(credits: bigint): string {
  const fraction = (credits % CREDITS_PER_DASH).toString().padStart(11, '0').replace(/0+$/, '')
  return `${credits / CREDITS_PER_DASH}${fraction ? `.${fraction}` : ''}`
}

/** Whether `text` is a base58 Platform id: 32 bytes. */
export function looksLikeId(text: string): boolean {
  try {
    return base58.decode(text).length === 32
  } catch {
    return false
  }
}
export const isPlatformAddress = (text: string) => /^tdash1/i.test(text.trim())
