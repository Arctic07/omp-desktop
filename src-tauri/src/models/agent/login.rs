//! The provider sign-in rows: what the settings page draws for a login provider.
//!
//! These are the engine's own facts (its login registry, its credential store and its `/logout`
//! account list), projected into the shapes the page reads. Nothing is derived here: a field is
//! present because the host answered it, and `authenticated` is the engine's cascade, not this
//! application's keyring - an OAuth credential lives in the engine's `agent.db`.

use serde::Serialize;

/// One provider the engine can sign in to, as its own login registry lists it.
///
/// `authenticated` is the engine's answer for the credential store (`provider_login_list`), not this
/// application's keyring: an OAuth login lives in the engine's `agent.db`, which is why the page
/// asks the host instead of its own tables. `accounts` is the same list `/logout` offers, so a
/// provider holding two subscriptions shows both.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct LoginProvider {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) authenticated: bool,
    pub(crate) available: bool,
    /// `idle` | `pending` | `authenticated` | `failed` | `cancelled`, as this host knows it.
    pub(crate) status: String,
    pub(crate) message: Option<String>,
    #[serde(rename = "awaitingCode")]
    pub(crate) awaiting_code: bool,
    pub(crate) accounts: Vec<LoginAccount>,
}

/// One stored account of a login provider.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct LoginAccount {
    pub(crate) id: i64,
    pub(crate) label: String,
    pub(crate) detail: String,
    pub(crate) active: bool,
    /// The provider's own word for disconnecting (`Disconnect Google Account`, …).
    #[serde(rename = "disconnectLabel")]
    pub(crate) disconnect_label: Option<String>,
    /// Where the user manages the grant at the provider, when that provider offers a page.
    pub(crate) manage: Option<LoginManageLink>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct LoginManageLink {
    pub(crate) label: String,
    pub(crate) url: String,
}

/// The provider sign-in list.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct LoginProviders {
    pub(crate) providers: Vec<LoginProvider>,
}

/// What one sign-in attempt has produced so far.
///
/// `status: "warning"` is an account-risk login that needs the reader's explicit press before the
/// browser opens: the engine's own warning text travels in `warning`, and the page sends
/// `accept_risk` back only from that press.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct LoginStart {
    #[serde(rename = "providerId")]
    pub(crate) provider_id: String,
    pub(crate) name: String,
    pub(crate) status: String,
    /// True while the engine waits for a pasted authorization code.
    #[serde(rename = "awaitingCode")]
    pub(crate) awaiting_code: bool,
    /// The address the browser must open; absent on a warning or a settled failure.
    pub(crate) url: Option<String>,
    pub(crate) instructions: Option<String>,
    pub(crate) message: Option<String>,
    pub(crate) detail: Option<String>,
    pub(crate) warning: Option<String>,
    /// Whether this process handed the address to the browser. False means the page must show it.
    pub(crate) opened: bool,
}

/// The answer to a paste-code submission or a cancel.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct LoginStep {
    #[serde(rename = "providerId")]
    pub(crate) provider_id: String,
    pub(crate) status: String,
    #[serde(rename = "awaitingCode")]
    pub(crate) awaiting_code: bool,
}

/// The answer to a disconnect: the provider's remaining accounts and its auth state.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct LoginLogout {
    #[serde(rename = "providerId")]
    pub(crate) provider_id: String,
    pub(crate) authenticated: bool,
    pub(crate) accounts: Vec<LoginAccount>,
    /// The provider's sign-out failed (its grant could not be revoked); the credential was still
    /// removed. Carried so the page can say so instead of showing a clean disconnect.
    #[serde(rename = "signOutWarning")]
    pub(crate) sign_out_warning: Option<String>,
}
