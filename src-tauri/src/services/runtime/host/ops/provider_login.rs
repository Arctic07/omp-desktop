//! Provider sign-in, the host side: the engine's own login flows, driven from the settings page.
//!
//! Engine 19.4.10 added `google-ai-ultra`, whose only credential is an OAuth sign-in; no desktop
//! build before this one called any of the engine's login commands. The flow itself runs in the
//! host (`host/src/provider-login.ts` — the same engine entry point the engine's RPC mode uses);
//! this module is the five frame calls behind the page's buttons.
//!
//! Unlike the provider-key pair in the parent module these are **not** best effort: the sign-in list
//! is the row that decides whether a provider can be used at all, so a host that cannot answer
//! reports the failure instead of answering "nothing". `provider_login_start` is budgeted as a
//! capability call because it waits for the engine's own network step (the authorize address or a
//! device code), `provider_logout` like a catalogue read because the engine runs the provider's
//! sign-out hook before it answers, and the two cheap steps like a connection.

use serde_json::{json, Value};

use crate::errors::IpcResult;
use crate::services::runtime::host::HostRuntime;
use crate::services::runtime::{CAPABILITY_TIMEOUT_MS, CONNECT_TIMEOUT_MS, MODELS_TIMEOUT_MS};

impl HostRuntime {
    /// The engine's sign-in providers, with this host process's attempt state and stored accounts.
    pub(crate) async fn provider_login_list(&self) -> IpcResult<Value> {
        self.call_ok(json!({"type": "provider_login_list"}), MODELS_TIMEOUT_MS)
            .await
    }

    /// Starts one sign-in; answers when the engine produced its browser address, or refused.
    ///
    /// The address is returned rather than opened here: the caller (`commands::provider_login`)
    /// hands it to the system browser through the same launcher a transcript link uses.
    pub(crate) async fn provider_login_start(
        &self,
        provider_id: &str,
        accept_risk: bool,
    ) -> IpcResult<Value> {
        self.call_ok(
            json!({
                "type": "provider_login_start",
                "providerId": provider_id,
                "acceptRisk": accept_risk,
            }),
            CAPABILITY_TIMEOUT_MS,
        )
        .await
    }

    /// Hands the engine the authorization code (or whole redirect URL) it is waiting for.
    pub(crate) async fn provider_login_code(
        &self,
        provider_id: &str,
        code: &str,
    ) -> IpcResult<Value> {
        self.call_ok(
            json!({"type": "provider_login_code", "providerId": provider_id, "code": code}),
            CONNECT_TIMEOUT_MS,
        )
        .await
    }

    /// Aborts one running sign-in. A flow that already settled is just dropped by the host.
    pub(crate) async fn provider_login_cancel(&self, provider_id: &str) -> IpcResult<Value> {
        self.call_ok(
            json!({"type": "provider_login_cancel", "providerId": provider_id}),
            CONNECT_TIMEOUT_MS,
        )
        .await
    }

    /// Disconnects one stored account of a login provider, revoking the grant where the rule says so.
    pub(crate) async fn provider_logout(
        &self,
        provider_id: &str,
        credential_id: i64,
    ) -> IpcResult<Value> {
        self.call_ok(
            json!({
                "type": "provider_logout",
                "providerId": provider_id,
                "credentialId": credential_id,
            }),
            MODELS_TIMEOUT_MS,
        )
        .await
    }
}
