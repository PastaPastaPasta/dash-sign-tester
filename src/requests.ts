import * as w from '@dashevo/evo-sdk'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { createBase58check } from '@scure/base'
import { type Ask, type IdentityInfo, InputError, formatDash, isPlatformAddress, looksLikeId } from './model'

export const DAY_MS = 86_400_000
const DPNS_CONTRACT = 'GWRSAVFMjXx8HpQFaNJMqBV7MBgMK4br5UESsB4S31Ec'
const TESTNET_P2PKH = 140
const TESTNET_P2SH = 19
const MIN_PAYOUT = 1_000_000n
const WITHDRAWAL_TX_BYTES = 190n
const CREDITS_PER_DUFF = 1000n
/** Platform keeps the last nonce in the low 40 bits; the rest mark the ones skipped before it. */
const NONCE_MASK = (1n << 40n) - 1n

let connecting: Promise<w.EvoSDK> | undefined

export function connect(): Promise<w.EvoSDK> {
  connecting ??= (async () => {
    await w.ensureInitialized()
    const sdk = w.EvoSDK.testnetTrusted()
    await sdk.connect()
    return sdk
  })().catch((error) => {
    connecting = undefined
    throw error
  })
  return connecting
}

export function withdrawalScript(address: string): Uint8Array {
  let bytes: Uint8Array
  try {
    bytes = createBase58check(sha256).decode(address.trim())
  } catch {
    throw new InputError('That is not a Dash address.')
  }
  if (bytes.length !== 21) throw new InputError('That is not a Dash address.')
  if (bytes[0] === TESTNET_P2PKH) return Uint8Array.from([0x76, 0xa9, 0x14, ...bytes.slice(1), 0x88, 0xac])
  if (bytes[0] === TESTNET_P2SH) return Uint8Array.from([0xa9, 0x14, ...bytes.slice(1), 0x87])
  throw new InputError('That is not a testnet address. Testnet addresses start with y, 8 or 9.')
}

export async function resolveIdentity(text: string): Promise<string> {
  const value = text.trim().replace(/^@/, '')
  if (!value) throw new InputError('Enter a username or an identity ID.')
  if (looksLikeId(value)) return value
  const sdk = await connect()
  const id = await sdk.dpns.resolveName(/\.dash$/i.test(value) ? value : `${value}.dash`)
  if (!id) throw new InputError(`There is no username "${value}" on testnet.`)
  return id
}

export async function loadIdentity(id: string): Promise<IdentityInfo> {
  const sdk = await connect()
  const [identity, name] = await Promise.all([sdk.identities.fetch(id), sdk.dpns.username(id).catch(() => undefined)])
  if (!identity) throw new InputError('That identity is not on testnet.')
  return {
    id,
    name: name?.replace(/\.dash$/, ''),
    balance: identity.balance,
    revision: identity.revision,
    keys: identity.publicKeys.map((key) => ({
      id: key.keyId,
      purpose: key.purpose,
      level: key.securityLevel,
      budget: key.totalBudget,
      expiresAt: key.expiresAt,
      disabled: key.disabledAt !== undefined,
    })),
  }
}

/** Signs Platform's proof that whoever adds a key holds it: 65 bytes, recoverable, low S. */
function proveKey(privateKey: Uint8Array, message: Uint8Array): Uint8Array {
  const signature = secp256k1.sign(sha256(sha256(message)), privateKey, { prehash: false, lowS: true, format: 'recovered' })
  return Uint8Array.from([31 + signature[0]!, ...signature.slice(1)])
}

export const nextNonce = (stored: bigint | undefined) => ((stored ?? 0n) & NONCE_MASK) + 1n

/** Platform's smallest withdrawal: what has to be paid out, plus the Core fee taken from it. */
export const minWithdrawal = (coreFeeRate: number) => MIN_PAYOUT + WITHDRAWAL_TX_BYTES * CREDITS_PER_DUFF * BigInt(coreFeeRate)

export interface ChainState {
  /** The nonce this request takes: one past the last one used. */
  nonce: bigint
  identity: IdentityInfo
}

function addKeyBytes(ask: Extract<Ask, { kind: 'addKey' }>, { identity, nonce }: ChainState, fee: number, now: number): Uint8Array {
  const privateKey = secp256k1.utils.randomSecretKey()
  const build = (signature: Uint8Array) =>
    new w.IdentityUpdateTransition({
      identityId: identity.id,
      revision: identity.revision + 1n,
      nonce,
      userFeeIncrease: fee,
      disablePublicKeys: [],
      addPublicKeys: [
        new w.IdentityPublicKeyInCreation({
          keyId: Math.max(...identity.keys.map((key) => key.id)) + 1,
          purpose: 'authentication',
          securityLevel: ask.keyKind === 'critical' ? 'critical' : 'high',
          keyType: 'ecdsa_secp256k1',
          isReadOnly: false,
          data: secp256k1.getPublicKey(privateKey, true),
          signature,
          ...(ask.keyKind === 'limited' ? { totalBudget: ask.budget, expiresAt: BigInt(now + ask.days * DAY_MS) } : {}),
        }),
      ],
    }).toStateTransition()
  try {
    return build(proveKey(privateKey, build(new Uint8Array(0)).getSignableBytes())).toBytes()
  } finally {
    privateKey.fill(0)
  }
}

function newLimits(ask: Extract<Ask, { kind: 'limits' }>, identity: IdentityInfo, now: number) {
  const key = identity.keys.find((candidate) => candidate.id === ask.keyId)
  if (!key) throw new InputError('That key is not on this identity.')
  if (!ask.addBudget && !ask.addDays) throw new InputError('Raise the spending limit, the expiry or both.')
  if (ask.addBudget && key.budget === undefined) throw new InputError('This key has no spending limit to raise.')
  if (ask.addDays && key.expiresAt === undefined) throw new InputError('This key has no expiry to move.')
  const from = Math.max(Number(key.expiresAt ?? 0n), now)
  if (!ask.addDays && key.expiresAt !== undefined && from === now) throw new InputError('This key has expired. Move its expiry too.')
  return {
    ...(ask.addBudget ? { totalBudget: key.budget! + ask.addBudget } : {}),
    ...(ask.addDays ? { expiresAt: BigInt(from + ask.addDays * DAY_MS) } : {}),
  }
}

/**
 * The SDK declares `IdentityCreditTransferOptions` twice, once for this constructor and once for
 * the facade that signs and sends, and TypeScript merges the two.
 */
const transferOptions = (options: { senderId: string; recipientId: string; amount: bigint; nonce: bigint; userFeeIncrease: number }) =>
  options as unknown as w.IdentityCreditTransferOptions

/** The unsigned transition for `ask`. Broadcasts nothing. Needs the wasm module initialized. */
export function transitionBytes(ask: Exclude<Ask, { kind: 'document' }>, chain: ChainState, fee = 0, now = Date.now()): Uint8Array {
  const { identity, nonce } = chain
  switch (ask.kind) {
    case 'transfer':
      if (ask.to === identity.id) throw new InputError('Send to a different identity than the one that signs.')
      if (isPlatformAddress(ask.to)) {
        let address: w.PlatformAddress
        try {
          address = w.PlatformAddress.fromBech32m(ask.to)
        } catch {
          throw new InputError('That is not a Platform address.')
        }
        return new w.IdentityCreditTransferToAddresses({
          senderId: identity.id,
          recipientAddresses: [new w.PlatformAddressOutput(address, ask.amount)],
          nonce,
          userFeeIncrease: fee,
        }).toStateTransition().toBytes()
      }
      return new w.IdentityCreditTransfer(transferOptions({ senderId: identity.id, recipientId: ask.to, amount: ask.amount, nonce, userFeeIncrease: fee }))
        .toStateTransition().toBytes()
    case 'withdraw':
      if (ask.amount < minWithdrawal(ask.coreFeeRate)) throw new InputError(`The smallest withdrawal at this fee rate is ${formatDash(minWithdrawal(ask.coreFeeRate))} DASH.`)
      return new w.IdentityCreditWithdrawalTransition({
        identityId: identity.id,
        amount: ask.amount,
        coreFeePerByte: ask.coreFeeRate,
        pooling: 'never',
        outputScript: w.CoreScript.fromBytes(withdrawalScript(ask.address)),
        nonce,
        userFeeIncrease: fee,
      }).toStateTransition().toBytes()
    case 'addKey':
      return addKeyBytes(ask, chain, fee, now)
    case 'limits':
      return new w.IdentityKeyLimitsUpdate({ identityId: identity.id, nonce, keyId: ask.keyId, ...newLimits(ask, identity, now), userFeeIncrease: fee })
        .toStateTransition().toBytes()
    case 'disableKey':
      return new w.IdentityUpdateTransition({
        identityId: identity.id,
        revision: identity.revision + 1n,
        nonce,
        userFeeIncrease: fee,
        disablePublicKeys: [ask.keyId],
        addPublicKeys: [],
      }).toStateTransition().toBytes()
  }
}

/** A DPNS preorder with random hashes: a real document that claims no name. */
function preorderBytes(sdk: w.EvoSDK, ownerId: string, nonce: bigint, fee: number): Uint8Array {
  const random = () => crypto.getRandomValues(new Uint8Array(32))
  // `fromObject` takes ids as bytes, though its type says Identifier.
  const fields = {
    $formatVersion: '0',
    $id: new Uint8Array(32),
    $ownerId: w.Identifier.fromBase58(ownerId).toBytes(),
    $dataContractId: w.Identifier.fromBase58(DPNS_CONTRACT).toBytes(),
    $type: 'preorder',
    $revision: 1n,
    $entropy: random(),
    ownerNameHash: random(),
    nameHash: random(),
  }
  const document = w.Document.fromObject(fields as unknown as w.DocumentObject, sdk.version())
  const create = new w.DocumentCreateTransition({ document, identityContractNonce: nonce })
  return w.BatchTransition.fromBatchedTransitions([new w.BatchedTransition(create.toDocumentTransition())], ownerId, fee)
    .toStateTransition().toBytes()
}

export async function buildTransition(ask: Ask, identityId: string, fee = 0) {
  const sdk = await connect()
  const identity = await loadIdentity(identityId)
  if (ask.kind === 'document') {
    const nonce = nextNonce(await sdk.identities.contractNonce(identityId, DPNS_CONTRACT))
    return { identity, bytes: preorderBytes(sdk, identityId, nonce, fee) }
  }
  const nonce = nextNonce(await sdk.identities.nonce(identityId))
  const resolved = ask.kind === 'transfer' && !isPlatformAddress(ask.to) ? { ...ask, to: await resolveIdentity(ask.to) } : ask
  return { identity, bytes: transitionBytes(resolved, { identity, nonce }, fee) }
}
