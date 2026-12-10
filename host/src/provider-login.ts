/**
 * Signing in to an OAuth provider: the engine's own login, driven from this application's settings.
 *
 * The engine owns every OAuth flow (`pi-ai`'s `registry/oauth`: loopback PKCE for most providers,
 * device codes for others, and per-provider hooks such as Google's DPoP-bound refresh token), and
 * the terminal's `/login` is only one caller of it. The desktop is the other: its Providers page
 * lists keys, and a provider whose only credential is a sign-in had no way to be reached from this
 * application at all. This module is the missing caller - the same engine entry points the engine's
 * own RPC mode uses (`modes/rpc/rpc-mode.ts`'s `get_login_providers` / `login` / `logout`), with the
 * two things a window needs instead of a terminal:
 *
 * - the flow's own browser address is handed back to the caller instead of being drawn as terminal
 *   text; the desktop opens it through the machine's browser (`src-tauri`'s `system_open`, the
 *   launcher a transcript link already uses), and the engine's loopback callback completes the
 *   sign-in;
 * - a dialog the flow raises before the browser opens is answered by an explicit press in the page,
 *   which is `provider_login_start`'s `acceptRisk` flag ("Accept and sign in" sends it). The engine's
 *   own warning text is returned and shown, never restated here.
 *
 * What is *not* here: any flow of its own. The provider list, names, availability, risk wording,
 * paste-code fallback, account labels, revoke-on-disconnect and the credential store all belong to
 * the engine; this module keeps one pending attempt per provider and forwards answers to it.
 *
 * Bounds and release points: `attempts` holds at most one entry per provider id (the engine's
 * registry is a fixed list), each released when the flow settles, when `provider_login_cancel`
 * aborts it, when the engine's own callback deadline (600 s) expires, or at process exit. A prompt
 * waiting for a pasted code carries the attempt's `AbortController`, so a cancel rejects it instead
 * of leaving the engine's flow parked.
 */

import { requireText } from './capabilities.ts'
import { PROVIDER_CODE_CHARS_MAX, PROVIDER_ID_MAX } from './constants.ts'
import { invalidInput } from './protocol/errors.ts'
import { logLine } from './log.ts'
import type { AuthStorage, SdkBundle } from './sdk.ts'
import type { SessionRegistry } from './sessions.ts'

/**
 * What this host knows about one provider's login attempt.
 *
 * `idle` is "nothing attempted in this process"; `authenticated` is the engine's answer once the
 * flow settled, not a claim this host remembers - every read asks the credential store again.
 */
type LoginStatus = 'idle' | 'pending' | 'authenticated' | 'failed' | 'cancelled'

/** One attempt this process is running or has run. */
interface Attempt {
  status: LoginStatus
  /** The engine's latest progress line (`onProgress`), shown beside the row. */
  message: string | undefined
  /** The address the browser has to open, once `onAuth` fired. */
  url: string | undefined
  launchUrl: string | undefined
  instructions: string | undefined
  /** True while the engine waits for a pasted authorization code. */
  awaitingCode: boolean
  /** The flow's failure text, shown when it settles as `failed`. */
  detail: string | undefined
  /** Aborts the engine's flow; every attempt owns one, and it is the release point. */
  readonly abort: AbortController
  /** Resolves the engine's pending code prompt, when one is open. */
  resolveCode: ((code: string) => void) | undefined
  /** The browser address arrived (or the flow failed before it did). */
  readonly firstStep: PromiseWithResolvers<void>
  /** The flow settled, either way. */
  readonly finished: PromiseWithResolvers<void>
}

/** What a command needs to serve a request: exactly the engine surface this module touches. */
export interface LoginPort {
  readonly sdk: Pick<
    SdkBundle,
    | 'oauthProviders'
    | 'isLoginListed'
    | 'loginRiskWarning'
    | 'getOAuthCredentialProvider'
    | 'listLogoutAccounts'
    | 'logoutCredential'
  >
  /** The engine's own credential store: the cascade that answers "signed in", and the login API. */
  readonly auth: AuthStorage
  /** The catalogue the freshly stored credential has to reach (`refreshProvider`). */
  readonly models: { refreshProvider(providerId: string, strategy?: 'online' | 'offline' | 'online-if-uncached'): Promise<void> }
  /** The open conversations, put back on their models after the catalogue moved. */
  readonly sessions: Pick<SessionRegistry, 'rebindModels'>
}

/** One stored account of a login provider, as the engine's own `/logout` lists them. */
interface AccountRow {
  readonly id: number
  readonly label: string
  readonly detail: string
  readonly active: boolean
  readonly disconnectLabel?: string
  readonly manage?: { readonly label: string; readonly url: string }
}

/** One provider row the settings page draws. */
interface ProviderRow {
  readonly id: string
  readonly name: string
  readonly authenticated: boolean
  readonly available: boolean
  readonly status: LoginStatus
  readonly message?: string
  readonly awaitingCode: boolean
  readonly accounts: AccountRow[]
}

/**
 * One attempt per provider, this process's whole state.
 *
 * Bounded by the engine's provider registry, and every entry is released on settle, cancel or exit
 * (`forgetLogins`). Keyed by provider id because that is what the commands address.
 */
const attempts = new Map<string, Attempt>()

/** The provider id a command named, validated at the frame boundary. */
function providerIdOf(raw: unknown): string {
  return requireText(raw, 'providerId', PROVIDER_ID_MAX)
}

/** The engine's row for this id, or a refusal naming it. */
function providerOf(port: LoginPort, id: string): { name: string; available: boolean } {
  const provider = port.sdk.oauthProviders().find(candidate => candidate.id === id)
  if (provider === undefined) throw invalidInput(`Unknown OAuth provider: ${id}`)
  return { name: provider.name, available: provider.available }
}

/** Whether a stored credential row exists for the provider — what "signed in" means here. */
function authenticated(port: LoginPort, id: string): boolean {
  return port.auth.keys.source(port.sdk.getOAuthCredentialProvider(id)) !== undefined
}

/** The accounts `/logout` would offer for this provider, active first. */
async function accountsOf(port: LoginPort, id: string): Promise<AccountRow[]> {
  const rows = await port.sdk.listLogoutAccounts(port.auth, id, '')
  return rows.map(row => ({
    id: row.credentialId,
    label: row.label,
    detail: row.detail,
    active: row.active,
    ...(row.connection === undefined ? {} : { disconnectLabel: row.connection.disconnectLabel }),
    ...(row.connection?.manage === undefined ? {} : { manage: row.connection.manage }),
  }))
}

/** One row per engine login provider, with this process's attempt state and stored accounts. */
export async function readLoginProviders(port: LoginPort): Promise<Record<string, unknown>> {
  const rows: ProviderRow[] = []
  for (const provider of port.sdk.oauthProviders()) {
    // A login a release has paused is not offered; one the user already holds stays listed even
    // while paused, which is the engine's own rule (`isLoginListed`).
    if (!port.sdk.isLoginListed(provider, port.auth.credentials)) continue
    const attempt = attempts.get(provider.id)
    const signedIn = authenticated(port, provider.id)
    rows.push({
      id: provider.id,
      name: provider.name,
      authenticated: signedIn,
      available: provider.available,
      status: attempt?.status ?? 'idle',
      ...(attempt?.message === undefined ? {} : { message: attempt.message }),
      awaitingCode: attempt?.awaitingCode === true,
      // The account list is asked for only where a credential can exist. `listLogoutAccounts`
      // re-reads the credential store before it answers, and the engine's registry offers 103
      // logins: asking all of them turned one list into 103 SQLite reads, on a page that polls
      // this while a sign-in runs. A provider no credential resolves for has no rows to list by
      // definition, so the answer is the same and costs nothing.
      accounts: signedIn || attempt?.status === 'pending' ? await accountsOf(port, provider.id) : [],
    })
  }
  return { providers: rows }
}

/**
 * Re-reads the catalogue and the open conversations after a credential landed.
 *
 * The engine's own post-login step (`AgentSession.refreshAfterLogin`) is provider-scoped and online
 * because a cached row would otherwise satisfy the refresh and leave the new credential's models
 * undiscovered; the session half of it (scoped models, an adopted default) is per conversation, and
 * this host's equivalent is `rebindModels`, the path `models_reload` already uses.
 */
async function refreshAfterLogin(port: LoginPort, id: string): Promise<void> {
  await port.models.refreshProvider(port.sdk.getOAuthCredentialProvider(id), 'online')
  await port.sessions.rebindModels()
}

/** The answer to `provider_login_start`, from the attempt as it stands. */
function startAnswer(id: string, name: string, attempt: Attempt, warning: string | undefined): Record<string, unknown> {
  return {
    providerId: id,
    name,
    status: attempt.status,
    awaitingCode: attempt.awaitingCode,
    ...(attempt.url === undefined ? {} : { url: attempt.url }),
    ...(attempt.launchUrl === undefined ? {} : { launchUrl: attempt.launchUrl }),
    ...(attempt.instructions === undefined ? {} : { instructions: attempt.instructions }),
    ...(attempt.message === undefined ? {} : { message: attempt.message }),
    ...(attempt.detail === undefined ? {} : { detail: attempt.detail }),
    ...(warning === undefined ? {} : { warning }),
  }
}

/**
 * Starts one sign-in and answers with what the window needs to draw it.
 *
 * The answer arrives when the flow reports its browser address (or fails before one), so a caller
 * that hangs on it is waiting for the engine's own first step, not for a login. Everything after
 * that — the callback, a pasted code, a refusal — is read through `readLoginProviders`.
 */
export async function startLogin(port: LoginPort, frame: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = providerIdOf(frame.providerId)
  const provider = providerOf(port, id)
  const acceptRisk = frame.acceptRisk === true

  const running = attempts.get(id)
  if (running?.status === 'pending') {
    // A second press while the browser is open answers the attempt already running instead of
    // starting a second flow (which would bind a second port and a second grant).
    return startAnswer(id, provider.name, running, undefined)
  }

  // The engine's own wording for an account-risk login, and the page's explicit press as the
  // answer: this host never answers "yes" to a warning the user has not read.
  const warning = port.sdk.loginRiskWarning(id)
  if (warning !== undefined && !acceptRisk) {
    return { providerId: id, name: provider.name, status: 'warning', warning }
  }

  const attempt: Attempt = {
    status: 'pending',
    message: undefined,
    url: undefined,
    launchUrl: undefined,
    instructions: undefined,
    awaitingCode: false,
    detail: undefined,
    abort: new AbortController(),
    resolveCode: undefined,
    firstStep: Promise.withResolvers<void>(),
    finished: Promise.withResolvers<void>(),
  }
  attempts.set(id, attempt)
  void runLogin(port, id, attempt, acceptRisk)
  await Promise.race([attempt.firstStep.promise, attempt.finished.promise])
  if (attempt.status === 'pending') return startAnswer(id, provider.name, attempt, warning)
  // Settled before any browser address: a refusal, a cancel or an engine failure the reader has to
  // see. A settled success is reported by the list, which is where the row's state comes from.
  if (attempt.status === 'failed') throw invalidInput(attempt.detail ?? `${id} could not be signed in.`)
  return startAnswer(id, provider.name, attempt, warning)
}

/** Runs the engine's flow for one attempt, reporting its first browser address through `firstStep`. */
async function runLogin(port: LoginPort, id: string, attempt: Attempt, acceptRisk: boolean): Promise<void> {
  try {
    await port.auth.oauth.login(id, {
      onAuth: info => {
        attempt.url = info.url
        attempt.launchUrl = info.launchUrl
        attempt.instructions = info.instructions
        attempt.firstStep.resolve()
      },
      onProgress: message => {
        attempt.message = message
      },
      onPrompt: prompt => {
        // The risk prompt is answered by the page's own press; anything else is the paste-code
        // fallback, which waits for `provider_login_code`.
        if (prompt.riskAcknowledgement === true) return Promise.resolve(acceptRisk ? 'yes' : 'no')
        attempt.awaitingCode = true
        attempt.message = prompt.message
        attempt.firstStep.resolve()
        return new Promise<string>((resolve, reject) => {
          attempt.resolveCode = resolve
          attempt.abort.signal.addEventListener(
            'abort',
            () => {
              attempt.awaitingCode = false
              reject(new Error('The sign-in was cancelled.'))
            },
            { once: true },
          )
        })
      },
      signal: attempt.abort.signal,
    })
    attempt.status = 'authenticated'
    attempt.message = undefined
    logLine(`provider login ${id}: signed in`)
    await refreshAfterLogin(port, id).catch(error => {
      // The credential is stored either way; only the catalogue read failed, and the next
      // `models_reload` retries it.
      logLine(`provider login ${id}: catalogue refresh failed (${errorText(error)})`)
    })
  } catch (error) {
    attempt.status = attempt.abort.signal.aborted ? 'cancelled' : 'failed'
    attempt.detail = errorText(error)
    logLine(`provider login ${id}: ${attempt.status}${attempt.detail === '' ? '' : ` (${attempt.detail})`}`)
  } finally {
    attempt.awaitingCode = false
    attempt.resolveCode = undefined
    attempt.firstStep.resolve()
    attempt.finished.resolve()
  }
}

/** Answers the engine's pending code prompt for one attempt. */
export function submitLoginCode(frame: Record<string, unknown>): Record<string, unknown> {
  const id = providerIdOf(frame.providerId)
  const code = requireText(frame.code, 'code', PROVIDER_CODE_CHARS_MAX).trim()
  const attempt = attempts.get(id)
  if (attempt === undefined || attempt.status !== 'pending' || attempt.resolveCode === undefined) {
    throw invalidInput(`No sign-in for ${id} is waiting for a code.`)
  }
  const resolve = attempt.resolveCode
  attempt.resolveCode = undefined
  attempt.awaitingCode = false
  resolve(code)
  return { providerId: id, status: attempt.status, awaitingCode: false }
}

/** Aborts one attempt; a settled attempt is just dropped. */
export function cancelLogin(frame: Record<string, unknown>): Record<string, unknown> {
  const id = providerIdOf(frame.providerId)
  const attempt = attempts.get(id)
  if (attempt === undefined) return { providerId: id, status: 'idle' }
  attempt.abort.abort()
  attempts.delete(id)
  return { providerId: id, status: 'cancelled' }
}

/**
 * Disconnects one stored account of a login provider.
 *
 * The engine's own `/logout` helper does the work: `signOut` revokes the grant where the provider's
 * rule declares a hook (Google's rule says a disconnect revokes, a local sign-out does not), the
 * credential is removed, and the provider's models are re-read online so the catalogue stops
 * offering what the removed credential unlocked.
 */
export async function logoutProvider(port: LoginPort, frame: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = providerIdOf(frame.providerId)
  const credentialId = frame.credentialId
  if (typeof credentialId !== 'number' || !Number.isInteger(credentialId) || credentialId < 0) {
    throw invalidInput('credentialId must be the integer id of a stored account.')
  }
  const provider = providerOf(port, id)
  attempts.delete(id)
  const result = await port.sdk.logoutCredential(
    {
      // The settings page is not a conversation: an empty session id is the engine's own way of
      // saying "no session's account was pinned", so every stored row is offered and none is
      // claimed as the active one by a session that does not exist.
      sessionId: '',
      refreshScopedModels: () => Promise.resolve(),
      modelRegistry: {
        authStorage: port.auth,
        refreshProvider: (providerId: string, strategy?: 'online' | 'offline' | 'online-if-uncached') =>
          port.models.refreshProvider(providerId, strategy),
      },
    },
    id,
    credentialId,
  )
  if (!result.removed) throw invalidInput(`Account ${String(credentialId)} is not stored for ${id}.`)
  await port.sessions.rebindModels()
  return {
    providerId: id,
    name: provider.name,
    authenticated: authenticated(port, id),
    accounts: await accountsOf(port, id),
    ...(result.signOutError === undefined ? {} : { signOutWarning: errorText(result.signOutError) }),
  }
}

/** Drops every attempt and aborts what is running; used when the host shuts down. */
export function forgetLogins(): void {
  for (const attempt of attempts.values()) attempt.abort.abort()
  attempts.clear()
}

/** One failure sentence for the wire: already redacted at the frame boundary, clamped here. */
function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const trimmed = message.trim()
  return trimmed.length <= 512 ? trimmed : `${trimmed.slice(0, 511)}…`
}
