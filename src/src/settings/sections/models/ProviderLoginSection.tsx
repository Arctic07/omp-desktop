import { useEffect, useState } from 'react'

import { toApiError, type ApiError } from '@/api/client'
import { openExternal } from '@/api/system'
import type { LoginProvider } from '@/api/types'
import { AnimatedBadge } from '@/components/motion/animated-badge'
import { Button } from '@/components/motion/button'
import { Input } from '@/components/motion/input'
import { useCopy } from '@/lib/i18n'
import { SettingsCard, SettingsEmpty, SettingsPager } from '@/settings/parts'
import { MODELS_COPY } from '@/settings/sections/models/copy'
import { WriteNotice } from '@/settings/sections/models/panel-state'
import {
  cancelProviderLogin,
  disconnectProviderAccount,
  refreshLogins,
  startProviderLogin,
  submitProviderLoginCode,
} from '@/state/model-store'
import { useStoreSelector } from '@/state/store'
import { modelStore } from '@/state/model-store'

/**
 * The engine's sign-in providers: providers whose credential is an OAuth login rather than a key.
 *
 * Their rows are not the key table's: an OAuth credential lives in the engine's `agent.db` (sealed
 * by the OS key vault where one exists), so nothing here belongs in this application's keyring and
 * an API-key field would have nowhere to write. The list, the provider names, the risk wording,
 * the account labels, the disconnect label and the manage page all come from the engine; this
 * section only draws them and sends back the one thing the engine cannot know: whether the reader
 * pressed the button.
 *
 * The engine's registry lists every login it offers (103 on engine 19.4.10, most of them subscription
 * providers), so the card is filtered and paged like the key table instead of printing all of them.
 * Signed-in and running rows sort first, which is the same rule the key table uses for `configured`.
 *
 * A sign-in completes in the browser, so the rows are re-read while an attempt is pending: the host
 * drives the engine's flow and its list reports the flow's state until the callback lands. Nothing
 * polls when nothing is pending.
 */

/** Rows per page, matching the key table's own bound. */
const PAGE_SIZE = 8

/** How often a pending sign-in is re-read; the engine's own callback deadline is ten minutes. */
const LOGIN_POLL_MS = 1_500

/** The sign-in rows, re-read while one attempt is pending. */
function useLoginRows(): LoginProvider[] {
  const logins = useStoreSelector(modelStore, (state) => state.logins)
  const busy = logins.some((provider) => provider.status === 'pending')
  useEffect(() => {
    if (!busy) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async (): Promise<void> => {
      if (cancelled) return
      await refreshLogins()
      timer = setTimeout(() => void read(), LOGIN_POLL_MS)
    }
    timer = setTimeout(() => void read(), LOGIN_POLL_MS)
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [busy])
  return logins
}

/** The status chip: the engine's authenticated fact first, the attempt state second. */
function badgeOf(provider: LoginProvider): {
  label: 'signed-in' | 'pending' | 'available' | 'unavailable' | 'failed'
  status: 'success' | 'info' | 'neutral' | 'warning'
} {
  if (provider.authenticated) return { label: 'signed-in', status: 'success' }
  if (provider.status === 'pending') return { label: 'pending', status: 'info' }
  if (provider.status === 'failed') return { label: 'failed', status: 'warning' }
  if (!provider.available) return { label: 'unavailable', status: 'neutral' }
  return { label: 'available', status: 'info' }
}

/** One row's last write: what the reader's press did, and why it failed. */
interface LoginOutcome {
  action: 'sign-in' | 'disconnect'
  failure: ApiError | null
  warning: string | null
}

/** One provider row: its accounts, its pending attempt, or its sign-in button. */
function LoginRow({ provider }: { provider: LoginProvider }) {
  const copy = useCopy(MODELS_COPY)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<LoginOutcome | null>(null)
  /** The engine's own account-risk wording, present only while that warning awaits a press. */
  const [warning, setWarning] = useState<string | null>(null)
  /** The browser address, kept only when the launcher refused it. */
  const [manual, setManual] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const badge = badgeOf(provider)

  async function signIn(acceptRisk: boolean): Promise<void> {
    if (busy) return
    setBusy(true)
    setOutcome(null)
    try {
      const answer = await startProviderLogin(provider.id, acceptRisk)
      setWarning(answer.warning ?? null)
      // `opened: false` means the launcher refused the address (or none was produced yet): the row
      // states it so the reader can still finish the flow by hand.
      setManual(answer.status !== 'warning' && !answer.opened ? (answer.url ?? null) : null)
      if (answer.status === 'failed') {
        setOutcome({ action: 'sign-in', failure: null, warning: answer.detail ?? null })
      }
    } catch (error) {
      setOutcome({ action: 'sign-in', failure: toApiError(error), warning: null })
    } finally {
      setBusy(false)
    }
  }

  async function submitCode(): Promise<void> {
    const value = code.trim()
    if (busy || value === '') return
    setBusy(true)
    setOutcome(null)
    try {
      await submitProviderLoginCode(provider.id, value)
      setCode('')
    } catch (error) {
      setOutcome({ action: 'sign-in', failure: toApiError(error), warning: null })
    } finally {
      setBusy(false)
    }
  }

  async function cancel(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await cancelProviderLogin(provider.id)
      setWarning(null)
      setManual(null)
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  async function disconnect(credentialId: number): Promise<void> {
    if (busy) return
    setBusy(true)
    setOutcome(null)
    try {
      await disconnectProviderAccount(provider.id, credentialId)
    } catch (error) {
      setOutcome({ action: 'disconnect', failure: toApiError(error), warning: null })
    } finally {
      setBusy(false)
    }
  }

  const statusLabel =
    badge.label === 'signed-in'
      ? copy.loginSignedIn
      : badge.label === 'pending'
        ? copy.loginPending
        : badge.label === 'failed'
          ? copy.loginFailed
          : badge.label === 'unavailable'
            ? copy.loginUnavailable
            : copy.loginAvailable

  return (
    <div className="border-b border-border/60 px-4 py-3 last:border-b-0">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <strong className="min-w-0 flex-1 truncate text-[13px] leading-[19px] font-medium text-foreground">
          {provider.name}
        </strong>
        <AnimatedBadge animated={false} status={badge.status} size="sm">
          {statusLabel}
        </AnimatedBadge>
        {provider.status === 'pending' || warning !== null ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void cancel()}>
            {copy.loginCancel}
          </Button>
        ) : (
          <Button
            size="sm"
            variant={provider.authenticated ? 'outline' : 'primary'}
            disabled={busy || (!provider.available && !provider.authenticated)}
            onClick={() => void signIn(warning !== null)}
          >
            {provider.authenticated ? copy.loginSignInAgain : copy.loginSignIn}
          </Button>
        )}
      </div>

      {warning === null ? null : (
        <div className="mt-2 flex flex-col gap-2">
          <p className="max-w-[620px] text-[13px] leading-[19px] text-muted-foreground">{warning}</p>
          <div className="flex justify-start">
            <Button size="sm" disabled={busy} onClick={() => void signIn(true)}>
              {copy.loginAccept}
            </Button>
          </div>
        </div>
      )}

      {provider.status === 'pending' ? (
        <p className="mt-2 text-[13px] leading-[19px] text-muted-foreground">
          {provider.message ?? copy.loginWaiting(provider.name)}
        </p>
      ) : null}

      {manual === null ? null : (
        <p className="mt-2 flex flex-col gap-1 text-[13px] leading-[19px] text-muted-foreground">
          {copy.loginOpenManually}
          <code className="block truncate rounded-lg bg-muted px-2 py-1 font-mono text-xs leading-[18px]">
            {manual}
          </code>
        </p>
      )}

      {provider.awaitingCode ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Input
            className="min-w-[220px] flex-1"
            value={code}
            onChange={setCode}
            placeholder={copy.loginCodeHint}
            aria-label={copy.loginCodeLabel}
          />
          <Button size="sm" disabled={busy || code.trim() === ''} onClick={() => void submitCode()}>
            {copy.loginSubmitCode}
          </Button>
        </div>
      ) : null}

      {provider.accounts.map((account) => (
        <div
          key={account.id}
          className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] leading-[19px]"
        >
          <span className="min-w-0 flex-1 truncate text-foreground">{account.label}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{account.detail}</span>
          {account.manage === undefined ? null : (
            <Button size="sm" variant="ghost" onClick={() => void openExternal(account.manage?.url ?? '')}>
              {account.manage.label}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disconnect(account.id)}>
            {account.disconnectLabel ?? copy.loginDisconnect}
          </Button>
        </div>
      ))}


      {outcome === null ? null : (
        <WriteNotice
          text={
            outcome.warning ??
            (outcome.action === 'disconnect' ? copy.loginDisconnected : copy.loginStarted)
          }
          error={outcome.failure}
        />
      )}
    </div>
  )
}

/** The sign-in card: nothing at all when the engine offers no login provider. */
export function ProviderLoginSection() {
  const copy = useCopy(MODELS_COPY)
  const providers = useLoginRows()
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  if (providers.length === 0) return null

  // Signed in and running rows first: a provider the reader is already using is what the card is
  // for, and the engine's registry order is alphabetical nowhere near that.
  const ordered = [...providers].sort((left, right) => {
    const weight = (provider: LoginProvider): number =>
      provider.status === 'pending' ? 0 : provider.authenticated ? 1 : provider.status === 'failed' ? 2 : 3
    return weight(left) - weight(right) || left.name.localeCompare(right.name)
  })
  const query = filter.trim().toLowerCase()
  const rows =
    query === ''
      ? ordered
      : ordered.filter((provider) =>
          [provider.id, provider.name, ...provider.accounts.map((account) => account.label)].some((fact) =>
            fact.toLowerCase().includes(query),
          ),
        )
  // The page is clamped rather than reset, the same rule the key table's pager uses.
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount)
  const pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  return (
    <>
      <p className="max-w-[620px] text-[13px] leading-[19px] text-muted-foreground">{copy.loginLead}</p>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="min-w-[220px] flex-1"
          value={filter}
          onChange={(value) => {
            setFilter(value)
            setPage(1)
          }}
          placeholder={copy.loginFilterPlaceholder}
          aria-label={copy.loginFilterLabel}
        />
      </div>

      <SettingsCard>
        {rows.length === 0 ? (
          <SettingsEmpty>{copy.loginNoMatch}</SettingsEmpty>
        ) : (
          pageRows.map((provider) => <LoginRow key={provider.id} provider={provider} />)
        )}
      </SettingsCard>

      <SettingsPager
        page={currentPage}
        pageCount={pageCount}
        total={rows.length}
        label={copy.loginPagerLabel}
        previous={copy.pagerPrevious}
        next={copy.pagerNext}
        status={copy.pagerStatus}
        totalLabel={copy.pagerTotal}
        onPage={setPage}
      />
    </>
  )
}
