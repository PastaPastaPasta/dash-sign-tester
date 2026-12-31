import * as w from '@dashevo/evo-sdk'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { createBase58check } from '@scure/base'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Ask, type IdentityInfo, formatDash, looksLikeId, parseDash } from './model'
import { DAY_MS, minWithdrawal, nextNonce, transitionBytes, withdrawalScript } from './requests'

const ALICE = '2GbdAouQuca93htg2Vd1baGfTvD5rrHYH9grazrk1s65'
const BOB = '64VKCEsdQnHvaKxVobZ2x4u93JJzuWi1SSDFdsCbVR9s'
const NOW = 1_798_758_300_000
const HASH = new Uint8Array(20).fill(7)
const address = (version: number) => createBase58check(sha256).encode(Uint8Array.from([version, ...HASH]))
const identity: IdentityInfo = {
  id: ALICE,
  balance: 10n ** 10n,
  revision: 4n,
  keys: [
    { id: 0, purpose: 'AUTHENTICATION', level: 'MASTER', disabled: false },
    { id: 5, purpose: 'AUTHENTICATION', level: 'HIGH', budget: 1000n, expiresAt: BigInt(NOW + DAY_MS), disabled: false },
    { id: 6, purpose: 'AUTHENTICATION', level: 'HIGH', budget: 1000n, expiresAt: BigInt(NOW - DAY_MS), disabled: false },
  ],
}
const build = (ask: Exclude<Ask, { kind: 'document' }>, fee = 0) => w.StateTransition.fromBytes(transitionBytes(ask, { identity, nonce: 9n }, fee, NOW))

beforeAll(() => w.ensureInitialized())

describe('amounts', () => {
  it('reads and writes DASH without rounding', () => {
    expect(parseDash('0.001')).toBe(100_000_000n)
    expect(parseDash('1,5')).toBe(150_000_000_000n)
    expect(parseDash('0.00000000001')).toBe(1n)
    expect(formatDash(100_000_000n)).toBe('0.001')
    expect(formatDash(200_000_000_000n)).toBe('2')
    for (const wrong of ['', '0', '.', '-1', '1e3', '0.000000000001']) expect(() => parseDash(wrong)).toThrow('Enter an amount')
  })
})

describe('ids and nonces', () => {
  it('takes only base58 of 32 bytes as an id', () => {
    expect(looksLikeId(ALICE)).toBe(true)
    expect(looksLikeId('z'.repeat(44))).toBe(false)
    expect(looksLikeId('alice')).toBe(false)
  })

  it('leaves out the bits that mark skipped nonces', () => {
    expect(nextNonce(undefined)).toBe(1n)
    expect(nextNonce(8n)).toBe(9n)
    expect(nextNonce((0b101n << 40n) | 8n)).toBe(9n)
  })
})

describe('withdrawalScript', () => {
  it('takes testnet addresses only', () => {
    expect(bytesToHex(withdrawalScript(address(140)))).toBe(`76a914${bytesToHex(HASH)}88ac`)
    expect(bytesToHex(withdrawalScript(address(19)))).toBe(`a914${bytesToHex(HASH)}87`)
    expect(() => withdrawalScript(address(76))).toThrow('not a testnet address')
    expect(() => withdrawalScript('nonsense')).toThrow('not a Dash address')
  })
})

describe('transitionBytes', () => {
  it('sends credits to an identity', () => {
    const transfer = w.IdentityCreditTransfer.fromStateTransition(build({ kind: 'transfer', to: BOB, amount: 5n }, 3))
    expect([transfer.senderId.toBase58(), transfer.recipientId.toBase58(), transfer.amount, transfer.nonce, transfer.userFeeIncrease]).toEqual([ALICE, BOB, 5n, 9n, 3])
    expect(transfer.signature).toHaveLength(0)
    expect(() => build({ kind: 'transfer', to: ALICE, amount: 5n })).toThrow('different identity')
  })

  it('withdraws to the script of the address', () => {
    const withdrawal = w.IdentityCreditWithdrawalTransition.fromStateTransition(build({ kind: 'withdraw', address: address(140), amount: minWithdrawal(144), coreFeeRate: 144 }))
    expect(withdrawal.outputScript?.toHex()).toBe(`76a914${bytesToHex(HASH)}88ac`)
    expect([withdrawal.amount, withdrawal.coreFeePerByte, withdrawal.nonce]).toEqual([28_360_000n, 144, 9n])
    expect(() => build({ kind: 'withdraw', address: address(140), amount: 1_189_999n, coreFeeRate: 1 })).toThrow('smallest withdrawal')
  })

  it('adds a key with limits, proved by the key itself', () => {
    const transition = build({ kind: 'addKey', keyKind: 'limited', budget: 77n, days: 2 })
    const update = w.IdentityUpdateTransition.fromStateTransition(transition)
    const key = update.publicKeyIdsToAdd[0]!
    expect([update.revision, update.nonce, key.keyId, key.totalBudget, key.expiresAt]).toEqual([5n, 9n, 7, 77n, BigInt(NOW + 2 * DAY_MS)])
    expect(key.securityLevel.toLowerCase()).toBe('high')
    const digest = sha256(sha256(transition.getSignableBytes()))
    const signature = Uint8Array.from([key.signature[0]! - 31, ...key.signature.slice(1)])
    const data = typeof key.data === 'string' ? hexToBytes(key.data) : key.data
    expect(bytesToHex(secp256k1.recoverPublicKey(signature, digest, { prehash: false }))).toBe(bytesToHex(data))
  })

  it('adds keys without limits at the level asked for', () => {
    const key = (keyKind: 'unlimited' | 'critical') =>
      w.IdentityUpdateTransition.fromStateTransition(build({ kind: 'addKey', keyKind, budget: 0n, days: 0 })).publicKeyIdsToAdd[0]!
    expect([key('unlimited').securityLevel.toLowerCase(), key('unlimited').totalBudget]).toEqual(['high', undefined])
    expect([key('critical').securityLevel.toLowerCase(), key('critical').expiresAt]).toEqual(['critical', undefined])
  })

  it('raises limits from what the key has, and from today once it has expired', () => {
    const limits = (ask: Omit<Extract<Ask, { kind: 'limits' }>, 'kind'>) => w.IdentityKeyLimitsUpdate.fromStateTransition(build({ kind: 'limits', ...ask }))
    const both = limits({ keyId: 5, addBudget: 500n, addDays: 7 })
    expect([both.keyId, both.totalBudget, both.expiresAt]).toEqual([5, 1500n, BigInt(NOW + 8 * DAY_MS)])
    expect(limits({ keyId: 5, addBudget: 500n }).expiresAt).toBeUndefined()
    expect(limits({ keyId: 6, addDays: 7 }).expiresAt).toBe(BigInt(NOW + 7 * DAY_MS))
    expect(() => limits({ keyId: 6, addBudget: 500n })).toThrow('has expired')
    expect(() => limits({ keyId: 5 })).toThrow('Raise the spending limit')
    expect(() => limits({ keyId: 0, addBudget: 1n })).toThrow('no spending limit')
  })

  it('turns a key off', () => {
    const update = w.IdentityUpdateTransition.fromStateTransition(build({ kind: 'disableKey', keyId: 5 }))
    expect([...update.publicKeyIdsToDisable]).toEqual([5])
    expect(update.publicKeyIdsToAdd).toHaveLength(0)
  })
})
