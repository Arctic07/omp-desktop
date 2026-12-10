//! Provider sign-in: the desktop's half of the engine's own OAuth flows.
//!
//! Engine 19.4.10 added `google-ai-ultra`, whose only credential is an OAuth sign-in; the desktop's
//! Providers page had no caller for any of the engine's login flows, so a keyless provider could not
//! be authenticated from this window at all. The host does the flow (`host/src/provider-login.ts`,
//! the same engine entry point its RPC mode uses); this module turns those frames into typed
//! answers and does the one thing a window owes a browser flow: hand the address to the machine.
//!
//! The address goes through [`system_open`], the launcher a transcript link already uses, so a
//! provider cannot talk this process into opening anything but an absolute http(s) URL. When the
//! launcher refuses, the address still travels back to the page (`opened: false`) and the panel
//! shows it for the user to copy - a refused launch must not read as a refused sign-in.

use serde_json::Value;
use tauri::State;

use crate::errors::{IpcError, IpcResult, INVALID_INPUT};
use crate::models::agent::{
    LoginAccount, LoginLogout, LoginManageLink, LoginProvider, LoginProviders, LoginStart,
    LoginStep,
};
use crate::services::system_open;
use crate::state::AppState;

/// Longest provider id this boundary accepts; the host's own bound is the same number.
const PROVIDER_ID_MAX: usize = 128;

/// Longest pasted authorization code (or redirect URL) this boundary accepts.
const CODE_MAX: usize = 8_192;

/// One provider id from the page, validated at the IPC boundary.
fn validate_provider(provider_id: &str) -> IpcResult<String> {
    let provider_id = provider_id.trim();
    if provider_id.is_empty() || provider_id.len() > PROVIDER_ID_MAX {
        return Err(IpcError::new(INVALID_INPUT, "A provider id is required."));
    }
    Ok(provider_id.to_owned())
}

/// The pasted authorization code (or whole redirect URL), trimmed and bounded.
///
/// Surrounding whitespace is a paste artefact rather than part of the code, and a control character
/// cannot be typed yet would travel into the engine's token exchange, so both stop at this boundary
/// - the same rule the key form applies. The cap is the host's own bound on the frame field, so a
/// value accepted here is never dropped later.
fn validate_code(raw: &str) -> IpcResult<&str> {
    let code = raw.trim();
    if code.is_empty() || code.len() > CODE_MAX {
        return Err(IpcError::new(
            INVALID_INPUT,
            "An authorization code is required.",
        ));
    }
    if code.chars().any(char::is_control) {
        return Err(IpcError::new(
            INVALID_INPUT,
            "An authorization code must not contain control characters.",
        ));
    }
    Ok(code)
}

/// The login providers the engine offers, with this host's attempt state and stored accounts.
///
/// A host that is not running has no login list to report, which is not an error: the models page
/// opens on a cold runtime too (`engine::providers` answers from this application's own tables), so
/// a card that failed the whole page because no engine existed would hide the key rows that work
/// without one. This is the catalogue read's own posture (`models_if_ready`): no opinion is an
/// empty answer. Once the host is running, its refusal is reported.
#[tauri::command]
pub(crate) async fn provider_login_list(
    state: State<'_, AppState>,
) -> Result<LoginProviders, IpcError> {
    if !state.runtime.is_ready() {
        return Ok(LoginProviders {
            providers: Vec::new(),
        });
    }
    let data = state.runtime.provider_login_list().await?;
    Ok(LoginProviders {
        providers: data
            .get("providers")
            .and_then(Value::as_array)
            .map(|rows| rows.iter().filter_map(login_provider).collect())
            .unwrap_or_default(),
    })
}

/// Starts one sign-in and opens the browser at the address the engine produced.
#[tauri::command]
pub(crate) async fn provider_login_start(
    state: State<'_, AppState>,
    provider_id: String,
    accept_risk: bool,
) -> Result<LoginStart, IpcError> {
    let provider_id = validate_provider(&provider_id)?;
    let data = state
        .runtime
        .provider_login_start(&provider_id, accept_risk)
        .await?;
    let url = data.get("url").and_then(Value::as_str).map(str::to_owned);
    // The launch is best effort: an address the launcher refuses is still one the user can copy,
    // and the flow is already waiting on its callback either way.
    let opened = match url.as_deref() {
        Some(address) => system_open::launch(address),
        None => false,
    };
    Ok(LoginStart {
        provider_id: field_str(&data, "providerId").unwrap_or(provider_id),
        name: field_str(&data, "name").unwrap_or_default(),
        status: field_str(&data, "status").unwrap_or_else(|| "pending".to_owned()),
        awaiting_code: field_bool(&data, "awaitingCode"),
        url,
        instructions: field_str(&data, "instructions"),
        message: field_str(&data, "message"),
        detail: field_str(&data, "detail"),
        warning: field_str(&data, "warning"),
        opened,
    })
}

/// Hands the engine the code (or whole redirect URL) it is waiting for.
#[tauri::command]
pub(crate) async fn provider_login_code(
    state: State<'_, AppState>,
    provider_id: String,
    code: String,
) -> Result<LoginStep, IpcError> {
    let provider_id = validate_provider(&provider_id)?;
    let code = validate_code(&code)?;
    let data = state
        .runtime
        .provider_login_code(&provider_id, code)
        .await?;
    Ok(login_step(&data, provider_id))
}

/// Aborts one running sign-in.
#[tauri::command]
pub(crate) async fn provider_login_cancel(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<LoginStep, IpcError> {
    let provider_id = validate_provider(&provider_id)?;
    let data = state.runtime.provider_login_cancel(&provider_id).await?;
    Ok(login_step(&data, provider_id))
}

/// Disconnects one stored account, running the provider's own sign-out hook.
#[tauri::command]
pub(crate) async fn provider_logout(
    state: State<'_, AppState>,
    provider_id: String,
    credential_id: i64,
) -> Result<LoginLogout, IpcError> {
    let provider_id = validate_provider(&provider_id)?;
    if credential_id < 0 {
        return Err(IpcError::new(
            INVALID_INPUT,
            "An account id must be a stored row.",
        ));
    }
    let data = state
        .runtime
        .provider_logout(&provider_id, credential_id)
        .await?;
    Ok(LoginLogout {
        provider_id: field_str(&data, "providerId").unwrap_or(provider_id),
        authenticated: field_bool(&data, "authenticated"),
        accounts: accounts_of(&data),
        sign_out_warning: field_str(&data, "signOutWarning"),
    })
}

/// One provider row, as the host answered it.
fn login_provider(row: &Value) -> Option<LoginProvider> {
    Some(LoginProvider {
        id: field_str(row, "id")?,
        name: field_str(row, "name")?,
        authenticated: field_bool(row, "authenticated"),
        available: field_bool(row, "available"),
        status: field_str(row, "status").unwrap_or_else(|| "idle".to_owned()),
        message: field_str(row, "message"),
        awaiting_code: field_bool(row, "awaitingCode"),
        accounts: accounts_of(row),
    })
}

/// The stored accounts a row carries; a provider the engine stores nothing for answers none.
fn accounts_of(row: &Value) -> Vec<LoginAccount> {
    row.get("accounts")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|account| {
                    Some(LoginAccount {
                        id: account.get("id").and_then(Value::as_i64)?,
                        label: field_str(account, "label").unwrap_or_default(),
                        detail: field_str(account, "detail").unwrap_or_default(),
                        active: field_bool(account, "active"),
                        disconnect_label: field_str(account, "disconnectLabel"),
                        manage: account.get("manage").and_then(|manage| {
                            Some(LoginManageLink {
                                label: field_str(manage, "label")?,
                                url: field_str(manage, "url")?,
                            })
                        }),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// A paste-code or cancel answer.
fn login_step(data: &Value, provider_id: String) -> LoginStep {
    LoginStep {
        provider_id: field_str(data, "providerId").unwrap_or(provider_id),
        status: field_str(data, "status").unwrap_or_else(|| "pending".to_owned()),
        awaiting_code: field_bool(data, "awaitingCode"),
    }
}

fn field_str(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .filter(|text| !text.is_empty())
}

fn field_bool(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    //! The host's own JSON, projected into the rows the page reads.
    //!
    //! The field names are the contract: a rename here without the frontend's is a settings card
    //! that draws empty rows, and `provider_login_list` is the one answer the page cannot re-derive.

    use super::*;
    use serde_json::json;

    fn listing() -> Value {
        json!({"providers": [{
            "id": "google-ai-ultra",
            "name": "Sign in with Google (AI Ultra)",
            "authenticated": false,
            "available": true,
            "status": "idle",
            "awaitingCode": false,
            "accounts": [{
                "id": 3,
                "label": "someone@example.test",
                "detail": "Google AI Ultra plan",
                "active": true,
                "disconnectLabel": "Disconnect Google Account",
                "manage": {"label": "Google Account Connections", "url": "https://myaccount.google.com/connections"}
            }]
        }]})
    }

    #[test]
    fn a_provider_row_keeps_the_engine_facts() {
        let row = login_provider(&listing()["providers"][0]).expect("a row");
        assert_eq!(row.id, "google-ai-ultra");
        assert_eq!(row.name, "Sign in with Google (AI Ultra)");
        assert_eq!(row.status, "idle");
        assert!(!row.authenticated);
        assert!(row.available);
        assert!(!row.awaiting_code);
        assert_eq!(row.accounts.len(), 1);
        let account = &row.accounts[0];
        assert_eq!(account.id, 3);
        assert_eq!(account.label, "someone@example.test");
        assert!(account.active);
        assert_eq!(
            account.disconnect_label.as_deref(),
            Some("Disconnect Google Account")
        );
        assert_eq!(
            account.manage.as_ref().map(|manage| manage.url.as_str()),
            Some("https://myaccount.google.com/connections")
        );
    }

    #[test]
    fn a_start_answer_names_the_browser_address_and_the_warning() {
        let start = LoginStart {
            provider_id: "plain".to_owned(),
            name: "Plain".to_owned(),
            status: "warning".to_owned(),
            awaiting_code: false,
            url: None,
            instructions: None,
            message: None,
            detail: None,
            warning: Some("Terms apply.".to_owned()),
            opened: false,
        };
        let wire = serde_json::to_value(start).expect("serializes");
        assert_eq!(wire["providerId"], "plain");
        assert_eq!(wire["awaitingCode"], false);
        assert_eq!(wire["warning"], "Terms apply.");
    }

    #[test]
    fn a_step_answer_refuses_an_id_the_host_never_answered() {
        // `providerId` is the host's when present and the caller's own when not.
        let echoed = login_step(
            &json!({"status": "pending", "awaitingCode": true}),
            "plain".to_owned(),
        );
        assert_eq!(echoed.provider_id, "plain");
        assert_eq!(echoed.status, "pending");
        assert!(echoed.awaiting_code);
        let owned = login_step(
            &json!({"providerId": "google-ai-ultra", "status": "idle"}),
            "ignored".to_owned(),
        );
        assert_eq!(owned.provider_id, "google-ai-ultra");
    }

    #[test]
    fn an_authorization_code_is_trimmed_bounded_and_free_of_control_characters() {
        assert_eq!(validate_code("  4/0Aabc \r\n").expect("trimmed"), "4/0Aabc");
        assert!(validate_code("   ").is_err());
        assert!(validate_code(&"x".repeat(CODE_MAX + 1)).is_err());
        // A newline would travel into the engine's token exchange, so it is refused outright
        // rather than trimmed away.
        assert!(validate_code("4/0A\nabc").is_err());
    }

    #[test]
    fn a_provider_id_is_bounded_at_the_boundary() {
        assert_eq!(
            validate_provider("  google-ai-ultra ").expect("trimmed"),
            "google-ai-ultra"
        );
        assert!(validate_provider("").is_err());
        assert!(validate_provider(&"x".repeat(PROVIDER_ID_MAX + 1)).is_err());
    }
}
