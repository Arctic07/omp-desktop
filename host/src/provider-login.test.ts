/**
 * Provider sign-in: the module that drives the engine's own OAuth flows from the desktop.
 *
 * The flows themselves are the engine's (`pi-ai`'s registry, exercised by its own test suite); what
 * is pinned here is this host's half of the contract: which providers it offers, that an unknown
 * id is refused, that an account-risk warning is answered only by the caller's explicit press, that
 * the flow's browser address reaches the caller while the attempt stays pending, that a paste-code
 * prompt is answered exactly once, and that a cancel releases the attempt.
 *
 * The engine's login API is replaced on the store instance (`Object.defineProperty`), which is the
 * only way to keep the rest of `AuthStorage` real: the account list and the "signed in" cascade are
 * read from the same store the flow would write to, so a fake credential would prove nothing.
 */

import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import type { OAuthProviderInfo } from '@oh-my-pi/pi-ai/oauth'
import { AuthStorage, SqliteAuthCredentialStore } from '@oh-my-pi/pi-ai'
import type { OAuthLoginController } from '@oh-my-pi/pi-ai'

import { cancelLogin, forgetLogins, logoutProvider, readLoginProviders, startLogin, submitLoginCode } from './provider-login.ts'
import type { LoginPort } from './provider-login.ts'

/** Every harness gets its own provider ids, so one test's attempt cannot reach another's. */
let harnessSeq = 0

/** One fake registry: the providers above, their risk wording, and the flow the test drives. */
interface Harness {
  readonly port: LoginPort
  readonly plain: OAuthProviderInfo
  readonly risky: OAuthProviderInfo
  readonly controls: OAuthLoginController[]
  readonly logins: string[]
  /** Resolves once the fake flow has been entered. */
  entered(provider: string): Promise<void>
  /** Settles the running flow, the way a completed browser callback would. */
  settle(): void
  /** How many times the account list was read; each read re-scans the credential store. */
  accountReads(): number
  dispose(): void
}

async function harness(options: { warning?: string; failWith?: string } = {}): Promise<Harness> {
  harnessSeq += 1
  const plain: OAuthProviderInfo = { id: `plain-login-${harnessSeq}`, name: 'Plain Login', available: true }
  const risky: OAuthProviderInfo = { id: `risky-login-${harnessSeq}`, name: 'Risky Login', available: true }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-provider-login-'))
  const inner = await SqliteAuthCredentialStore.open(path.join(dir, 'agent.db'))
  const auth = new AuthStorage(inner)
  await auth.credentials.reload()

  let accountReads = 0
  const controls: OAuthLoginController[] = []
  const logins: string[] = []
  const waiters: Array<() => void> = []
  const settlements: Array<() => void> = []
  Object.defineProperty(auth, 'oauth', {
    configurable: true,
    value: {
      login: async (provider: string, controller: OAuthLoginController) => {
        logins.push(provider)
        controls.push(controller)
        for (const waiter of waiters.splice(0)) waiter()
        if (options.failWith !== undefined) throw new Error(options.failWith)
        // A real flow waits on its callback: the attempt stays pending until the test settles it.
        await new Promise<void>((resolve, reject) => {
          controller.signal?.addEventListener('abort', () => reject(new Error('The sign-in was cancelled.')), {
            once: true,
          })
          settlements.push(resolve)
        })
      },
    },
  })

  const port: LoginPort = {
    sdk: {
      oauthProviders: () => [plain, risky],
      isLoginListed: () => true,
      loginRiskWarning: provider => (provider === risky.id ? options.warning ?? 'Serves your plan quota.' : undefined),
      getOAuthCredentialProvider: provider => provider,
      listLogoutAccounts: async () => {
        accountReads += 1
        return []
      },
      logoutCredential: async () => ({ removed: true }),
    },
    auth,
    models: { refreshProvider: async () => {} },
    sessions: { rebindModels: async () => 0 },
  }
  return {
    port,
    plain,
    risky,
    controls,
    logins,
    async entered(provider: string) {
      while (logins.length === 0 || logins.at(-1) !== provider) {
        await new Promise<void>(resolve => waiters.push(resolve))
      }
    },
    settle() {
      for (const settlement of settlements.splice(0)) settlement()
    },
    accountReads: () => accountReads,
    dispose() {
      forgetLogins()
      auth.close()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Lets the started flow run to its next await. */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

test('the list is the engine registry, with this process state and the stored accounts', async () => {
  const harnessed = await harness()
  try {
    const answer = (await readLoginProviders(harnessed.port)) as { providers: Array<Record<string, unknown>> }
    assert.deepEqual(
      answer.providers.map(row => [row.id, row.status, row.authenticated, row.awaitingCode]),
      [
        [harnessed.plain.id, 'idle', false, false],
        [harnessed.risky.id, 'idle', false, false],
      ],
    )
    assert.equal(answer.providers.length, 2)
  } finally {
    harnessed.dispose()
  }
})

test('an unknown provider is refused before any flow starts', async () => {
  const harnessed = await harness()
  try {
    await assert.rejects(
      () => startLogin(harnessed.port, { providerId: 'no-such-provider' }),
      /Unknown OAuth provider/,
    )
    assert.deepEqual(harnessed.logins, [])
  } finally {
    harnessed.dispose()
  }
})

test('an account-risk login is answered only by the caller’s press', async () => {
  const harnessed = await harness({ warning: 'Google may use your prompts.' })
  try {
    const answer = (await startLogin(harnessed.port, { providerId: harnessed.risky.id })) as Record<string, unknown>
    assert.equal(answer.status, 'warning')
    assert.equal(answer.warning, 'Google may use your prompts.')
    // Nothing ran: the warning is the engine's, and this host never answers it on the reader's behalf.
    assert.deepEqual(harnessed.logins, [])

    const acceptedStart = startLogin(harnessed.port, { providerId: harnessed.risky.id, acceptRisk: true })
    await harnessed.entered(harnessed.risky.id)
    harnessed.controls[0]?.onAuth({ url: 'https://accounts.example.test/authorize' })
    const accepted = (await acceptedStart) as Record<string, unknown>
    assert.equal(accepted.status, 'pending')
    assert.deepEqual(harnessed.logins, [harnessed.risky.id])
    harnessed.settle()
    await tick()
  } finally {
    harnessed.dispose()
  }
})

test('the browser address reaches the caller while the attempt stays pending', async () => {
  const harnessed = await harness()
  try {
    const started = startLogin(harnessed.port, { providerId: harnessed.plain.id })
    await harnessed.entered(harnessed.plain.id)
    harnessed.controls[0]?.onAuth({
      url: 'https://accounts.example.test/authorize?code=abc',
      launchUrl: 'https://accounts.example.test/authorize?code=abc',
      instructions: 'Sign in with the account you want to use.',
    })
    const answer = (await started) as Record<string, unknown>
    assert.equal(answer.status, 'pending')
    assert.equal(answer.url, 'https://accounts.example.test/authorize?code=abc')
    assert.equal(answer.instructions, 'Sign in with the account you want to use.')

    const rows = (await readLoginProviders(harnessed.port)) as { providers: Array<Record<string, unknown>> }
    assert.equal(rows.providers[0]?.status, 'pending')
    harnessed.settle()
  } finally {
    harnessed.dispose()
  }
})

test('a settled flow reports the stored credential as signed in', async () => {
  const harnessed = await harness()
  try {
    const started = startLogin(harnessed.port, { providerId: harnessed.plain.id })
    await harnessed.entered(harnessed.plain.id)
    harnessed.controls[0]?.onAuth({ url: 'https://accounts.example.test/authorize' })
    await started
    harnessed.settle()
    await tick()
    const rows = (await readLoginProviders(harnessed.port)) as { providers: Array<Record<string, unknown>> }
    assert.equal(rows.providers[0]?.status, 'authenticated')
  } finally {
    harnessed.dispose()
  }
})

test('a paste-code prompt is answered once, and a cancel releases the attempt', async () => {
  const harnessed = await harness()
  try {
    const started = startLogin(harnessed.port, { providerId: harnessed.plain.id })
    await harnessed.entered(harnessed.plain.id)
    const code = harnessed.controls[0]?.onPrompt({ message: 'Paste the authorization code' })
    assert.ok(code !== undefined)
    const answer = (await started) as Record<string, unknown>
    assert.equal(answer.awaitingCode, true)

    // One answer, and only while the flow waits: the second call has nothing to resolve.
    assert.deepEqual(submitLoginCode({ providerId: harnessed.plain.id, code: ' 4/0Aabc  ' }), {
      providerId: harnessed.plain.id,
      status: 'pending',
      awaitingCode: false,
    })
    // The command is synchronous: a frame with nothing to answer is refused outright, which is
    // what the dispatcher turns into an error answer.
    assert.throws(() => submitLoginCode({ providerId: harnessed.plain.id, code: 'again' }), /is waiting for a code/)
    assert.equal((await code) ?? '', '4/0Aabc')
  } finally {
    harnessed.dispose()
  }
})

test('a cancel stops the engine flow and clears the row', async () => {
  const harnessed = await harness()
  try {
    const started = startLogin(harnessed.port, { providerId: harnessed.plain.id })
    await harnessed.entered(harnessed.plain.id)
    harnessed.controls[0]?.onAuth({ url: 'https://accounts.example.test/authorize' })
    const answer = (await started) as Record<string, unknown>
    assert.equal(answer.status, 'pending')
    assert.deepEqual(cancelLogin({ providerId: harnessed.plain.id }), { providerId: harnessed.plain.id, status: 'cancelled' })
    assert.equal(harnessed.controls[0]?.signal?.aborted, true)
    await tick()
    const rows = (await readLoginProviders(harnessed.port)) as { providers: Array<Record<string, unknown>> }
    assert.equal(rows.providers[0]?.status, 'idle')
  } finally {
    harnessed.dispose()
  }
})

test('a flow that fails before its browser address is reported, not swallowed', async () => {
  const harnessed = await harness({ failWith: 'No plan scope was granted.' })
  try {
    await assert.rejects(
      () => startLogin(harnessed.port, { providerId: harnessed.plain.id }),
      /No plan scope was granted\./,
    )
  } finally {
    harnessed.dispose()
  }
})

test('a disconnect must name a stored account', async () => {
  const harnessed = await harness()
  try {
    await assert.rejects(() => logoutProvider(harnessed.port, { providerId: harnessed.plain.id }), /credentialId/)
    await assert.rejects(
      () => logoutProvider(harnessed.port, { providerId: harnessed.plain.id, credentialId: -1 }),
      /credentialId/,
    )
  } finally {
    harnessed.dispose()
  }
})

/**
 * The account list is asked for only where a credential can exist.
 *
 * `listLogoutAccounts` re-scans the credential store before it answers, and the engine's registry
 * offers 103 logins; asking every row made one list 103 store reads, on a page that polls this
 * while a sign-in runs. A provider no credential resolves for has no accounts by definition, so the
 * gate is not an optimization that changes an answer.
 */
test('a list of unsigned-in providers costs no credential-store read', async () => {
  const harnessed = await harness()
  try {
    const before = harnessed.accountReads()
    const answer = (await readLoginProviders(harnessed.port)) as { providers: Array<Record<string, unknown>> }
    assert.equal(answer.providers.length, 2)
    assert.deepEqual(
      answer.providers.map(row => row.accounts),
      [[], []],
    )
    assert.equal(harnessed.accountReads() - before, 0)
  } finally {
    harnessed.dispose()
  }
})
