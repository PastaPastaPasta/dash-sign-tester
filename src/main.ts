import QRCode from 'qrcode'
import { type Ask, type IdentityInfo, type IdentityKey, type KeyKind, InputError, formatDash, looksLikeId, parseDash } from './model'
import { EXPECTED, FAULTS, type Fault, MAX_MINUTES, buildSignUri, outcomeOf } from './uri'

interface SavedRequest {
  id: string
  what: string
  signer: string
  uri: string
  expiresAt: number
  identityId: string
  balance: string
  keyId?: number
  fault: Fault
  answer?: string
}

/** The SDK is about 11 MB, so the page works before it has arrived. */
const platform = () => import('./requests')

const STORE = 'dash-sign-tester:requests'
const STORE_WHO = 'dash-sign-tester:who'
const KEEP = 12
const EXPLORER = 'https://testnet.pe.dashhq.org/identity/'

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T
const value = (id: string) => $<HTMLInputElement | HTMLSelectElement>(id).value.trim()
const form = $<HTMLFormElement>('form')
const dialog = $<HTMLDialogElement>('request')

function read(): SavedRequest[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]')
    return Array.isArray(saved) ? saved : []
  } catch {
    return []
  }
}

function remember(key: string, text: string) {
  try {
    localStorage.setItem(key, text)
  } catch {
    // Private windows may refuse storage; the page works without its history.
  }
}

const write = (requests: SavedRequest[]) => remember(STORE, JSON.stringify(requests.slice(0, KEEP)))

function savedWho(): string {
  try {
    return localStorage.getItem(STORE_WHO) ?? ''
  } catch {
    return ''
  }
}

const shortId = (id: string) => `${id.slice(0, 6)}…${id.slice(-4)}`
const day = (ms: bigint | number) => new Date(Number(ms)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function describeKey(key: IdentityKey): string {
  const limits = [
    key.budget === undefined ? '' : `limit ${formatDash(key.budget)} DASH`,
    key.expiresAt === undefined ? '' : `${Number(key.expiresAt) < Date.now() ? 'expired' : 'until'} ${day(key.expiresAt)}`,
  ].filter(Boolean)
  return `Key ${key.id}: ${limits.join(', ')}`
}

function problem(error: unknown): string {
  if (error instanceof InputError) return error.message
  console.error(error)
  const detail = error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? error)
  return `That did not work. Try again in a moment. (${detail.slice(0, 160)})`
}

function wholeNumber(id: string, label: string, min: number, max: number): number {
  const text = value(id)
  const number = Number(text)
  if (!/^\d+$/.test(text) || number < min || number > max) throw new InputError(`${label} has to be a whole number from ${min} to ${max}.`)
  return number
}

let identity: IdentityInfo | undefined
let loadCount = 0

function fillKeys() {
  const limited = identity?.keys.filter((key) => !key.disabled && (key.budget !== undefined || key.expiresAt !== undefined)) ?? []
  for (const id of ['limits-key', 'disable-key']) {
    const select = $<HTMLSelectElement>(id)
    const chosen = select.value
    const empty = identity ? 'No key with limits yet' : 'Load your identity first'
    select.replaceChildren(...(limited.length ? limited.map((key) => new Option(describeKey(key), String(key.id))) : [new Option(empty, '')]))
    if (limited.some((key) => String(key.id) === chosen)) select.value = chosen
  }
}

function showIdentity(info: IdentityInfo) {
  identity = info
  const link = Object.assign(document.createElement('a'), { href: EXPLORER + info.id, target: '_blank', rel: 'noopener', textContent: shortId(info.id), title: info.id })
  $('who-status').replaceChildren(`${info.name ?? 'No username'} (`, link, `) holds ${formatDash(info.balance)} DASH.`)
  fillKeys()
}

async function useIdentity(): Promise<IdentityInfo> {
  const turn = ++loadCount
  const typed = value('who')
  $('who-status').textContent = 'Looking it up on testnet…'
  identity = undefined
  fillKeys()
  try {
    const { loadIdentity, resolveIdentity } = await platform()
    const info = await loadIdentity(await resolveIdentity(typed))
    if (turn === loadCount) {
      showIdentity(info)
      remember(STORE_WHO, typed)
    }
    return info
  } catch (error) {
    if (turn === loadCount) $('who-status').textContent = problem(error)
    throw error
  }
}

const kind = () => new FormData(form).get('kind') as Ask['kind']

function showPanel() {
  document.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => panel.classList.toggle('on', panel.dataset.panel === kind()))
}

function showKeyLimits() {
  const limited = value('key-kind') === 'limited'
  $('key-budget').disabled = !limited
  $('key-days').disabled = !limited
}

function chosenKey(id: string): number {
  if (!value(id)) throw new InputError('Choose a key with limits, or add one first.')
  return Number(value(id))
}

function readAsk(): { ask: Ask; what: string } {
  switch (kind()) {
    case 'transfer': {
      const ask: Ask = { kind: 'transfer', to: value('transfer-to'), amount: parseDash(value('transfer-amount')) }
      if (!ask.to) throw new InputError('Enter who gets the credits.')
      return { ask, what: `Send ${formatDash(ask.amount)} DASH to ${ask.to.length > 24 ? shortId(ask.to) : ask.to}` }
    }
    case 'withdraw': {
      const ask: Ask = { kind: 'withdraw', address: value('withdraw-address'), amount: parseDash(value('withdraw-amount')), coreFeeRate: Number(value('core-rate')) }
      if (!ask.address) throw new InputError('Enter a testnet address to withdraw to.')
      return { ask, what: `Withdraw ${formatDash(ask.amount)} DASH to ${shortId(ask.address)}` }
    }
    case 'addKey': {
      const keyKind = value('key-kind') as KeyKind
      const limited = keyKind === 'limited'
      const ask: Ask = {
        kind: 'addKey',
        keyKind,
        budget: limited ? parseDash(value('key-budget')) : 0n,
        days: limited ? wholeNumber('key-days', 'The number of days', 1, 3650) : 0,
      }
      const what = { limited: `Add a key with a limit of ${formatDash(ask.budget)} DASH for ${ask.days} days`, unlimited: 'Add a key without limits', critical: 'Add a critical key for every contract' }
      return { ask, what: what[keyKind] }
    }
    case 'limits': {
      const ask: Ask = {
        kind: 'limits',
        keyId: chosenKey('limits-key'),
        addBudget: value('limits-budget') ? parseDash(value('limits-budget')) : undefined,
        addDays: value('limits-days') ? wholeNumber('limits-days', 'The number of days', 1, 3650) : undefined,
      }
      const parts = [ask.addBudget && `${formatDash(ask.addBudget)} DASH more`, ask.addDays && `${ask.addDays} days more`].filter(Boolean)
      return { ask, what: `Raise the limits of key ${ask.keyId}: ${parts.join(', ')}` }
    }
    case 'disableKey': {
      const keyId = chosenKey('disable-key')
      return { ask: { kind: 'disableKey', keyId }, what: `Turn off key ${keyId}` }
    }
    case 'document':
      return { ask: { kind: 'document' }, what: 'Write a document' }
  }
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, '0')).join('')

async function createRequest() {
  const { ask, what } = readAsk()
  const minutes = wholeNumber('minutes', 'The time it stays valid', 1, MAX_MINUTES)
  const fee = wholeNumber('fee', 'The raised fee', 0, 1000)
  const appId = value('app-id') || undefined
  if (appId && !looksLikeId(appId)) throw new InputError('The app contract ID is not valid.')
  const fault = value('fault') as Fault
  const signer = identity ?? (await useIdentity())
  const turn = loadCount
  const { buildTransition } = await platform()
  const built = await buildTransition(ask, signer.id, fee)
  if (turn !== loadCount) throw new InputError('The identity was changed meanwhile. Create the request again.')
  showIdentity(built.identity)
  const id = newId()
  const callbackUrl = $('come-back').checked ? `${location.origin}${location.pathname}?r=${id}` : undefined
  const request: SavedRequest = {
    ...buildSignUri({ transition: built.bytes, minutes, callbackUrl, appId, fault }),
    id,
    what,
    signer: built.identity.name ?? shortId(signer.id),
    identityId: signer.id,
    balance: built.identity.balance.toString(),
    keyId: ask.kind === 'limits' ? ask.keyId : undefined,
    fault,
  }
  write([request, ...read()])
  showRecent()
  await showRequest(request)
}

let shown: SavedRequest | undefined

function showStatus() {
  if (!shown || !dialog.open) return
  const answer = read().find((request) => request.id === shown?.id)?.answer
  const left = shown.expiresAt - Math.floor(Date.now() / 1000)
  const expected = shown.fault === 'none' ? '' : 'This one is wrong on purpose, so the wallet has to refuse it. '
  if (answer) $('request-status').textContent = `The wallet answered: ${outcomeOf(answer).title}.`
  else if (left <= 0) $('request-status').textContent = `${expected}This request has expired. An answered one still shows its result in the wallet.`
  else $('request-status').textContent = `${expected}Valid for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}. A scanned request shows its result only in the wallet.`
}

async function showRequest(request: SavedRequest) {
  shown = request
  $('request-what').textContent = `${request.what}, signed by ${request.signer}`
  $<HTMLAnchorElement>('open').href = request.uri
  $('copy').textContent = 'Copy link'
  if (!dialog.open) dialog.showModal()
  showStatus()
  const canvas = $<HTMLCanvasElement>('qr')
  try {
    await QRCode.toCanvas(canvas, request.uri, { width: 528, margin: 2, errorCorrectionLevel: 'L' })
    canvas.removeAttribute('style')
    canvas.hidden = false
  } catch (error) {
    console.error(error)
    canvas.hidden = true
  }
}

function showRecent() {
  const requests = read()
  $('recent-empty').hidden = requests.length > 0
  $('recent-list').replaceChildren(
    ...requests.map((request) => {
      const row = document.createElement('li')
      const text = document.createElement('div')
      const state = Object.assign(document.createElement('p'), {
        className: 'muted',
        textContent: request.answer ? outcomeOf(request.answer).title : request.expiresAt * 1000 < Date.now() ? 'Expired, no answer seen here' : 'No answer seen here yet',
      })
      text.append(Object.assign(document.createElement('p'), { textContent: request.what }), state)
      const open = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: 'Show' })
      open.setAttribute('aria-label', `Show: ${request.what}`)
      open.addEventListener('click', () => void showRequest(request))
      row.append(text, open)
      return row
    }),
  )
}

async function showReturn() {
  const query = new URLSearchParams(location.search)
  const answer = query.get('ac')
  if (answer === null) return
  // A reload must not put this answer over a newer one.
  history.replaceState(null, '', location.pathname)
  const requests = read()
  const request = requests.find((candidate) => candidate.id === query.get('r'))
  if (request) {
    request.answer = answer
    write(requests)
    showRecent()
  }
  const expected = request && request.fault !== 'none' ? EXPECTED[request.fault] : undefined
  const outcome = outcomeOf(answer)
  $('returned').hidden = false
  $('returned').dataset.tone = expected ? (expected === answer ? 'good' : 'bad') : outcome.tone
  $('returned-title').textContent = outcome.title
  $('returned-text').textContent = expected
    ? expected === answer
      ? 'That is the expected answer: this request was wrong on purpose.'
      : `This request was wrong on purpose. The expected answer is "${outcomeOf(expected).title}".`
    : outcome.text
  $('returned-what').textContent = `${request?.what ?? 'A request from another browser'} (answer: ${answer.slice(0, 20)})`
  if (!request) return
  $('returned-change').textContent = 'Reading the identity on testnet…'
  try {
    const { loadIdentity } = await platform()
    const now = await loadIdentity(request.identityId)
    const key = now.keys.find((candidate) => candidate.id === request.keyId)
    $('returned-change').textContent = `Balance: ${formatDash(BigInt(request.balance))} before, ${formatDash(now.balance)} DASH now.${key ? ` ${describeKey(key)}.` : ''}`
  } catch (error) {
    $('returned-change').textContent = problem(error)
  }
}

$<HTMLSelectElement>('fault').replaceChildren(...Object.entries(FAULTS).map(([name, label]) => new Option(label, name)))
$('who').value = savedWho()
showPanel()
showKeyLimits()
showRecent()

form.addEventListener('change', showPanel)
$('key-kind').addEventListener('change', showKeyLimits)
$('who').addEventListener('input', () => {
  loadCount++
  identity = undefined
  fillKeys()
  $('who-status').textContent = 'The wallet has to be on testnet, with this identity in it.'
})
$('who').addEventListener('change', () => void useIdentity().catch(() => undefined))
$('load').addEventListener('click', () => void useIdentity().catch(() => undefined))
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const button = $<HTMLButtonElement>('create')
  if (button.disabled) return
  button.disabled = true
  button.textContent = 'Creating…'
  $('error').textContent = ''
  try {
    await createRequest()
  } catch (error) {
    $('error').textContent = problem(error)
  } finally {
    button.disabled = false
    button.textContent = 'Create request'
  }
})
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shown?.uri ?? '')
    $('copy').textContent = '✓ Copied'
  } catch {
    $('copy').textContent = 'Could not copy'
  }
})
$('close').addEventListener('click', () => dialog.close())
window.addEventListener('storage', () => {
  showRecent()
  showStatus()
})
setInterval(showStatus, 1000)

void showReturn()
void platform().then(({ connect }) => connect()).catch(() => undefined)
if (savedWho()) void useIdentity().catch(() => undefined)
