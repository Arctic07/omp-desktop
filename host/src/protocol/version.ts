/**
 * The handshake's protocol version, with the reason each step exists.
 *
 * This lives beside the rest of the frame vocabulary rather than in `constants.ts`: the number is
 * not a tuning knob, it is the rule that decides which command table an artifact may speak, and the
 * history below is what a bump author has to read before adding a command. The Rust side carries
 * the same number with the same reasoning in `src-tauri/src/services/runtime/mod.rs`; the two step
 * together or the handshake refuses.
 */

/**
 * Handshake protocol version advertised by `hello` and confirmed by `hello_ok`.
 *
 * 2 was the vocabulary that includes the engine-state commands: the model-role reads and writes
 * (`model_roles` / `model_role_candidates` / `model_role_set`) and the capability commands
 * (`skills_list`, `skills_set`, `mcp_list`, `mcp_set_enabled`, `memory_status`, `memory_action`,
 * `usage_summary`). A host built before them answers `hello` with 1, and without a version change
 * it would accept the handshake and then absorb every one of those commands in `dispatch.ts`'s
 * unknown-frame branch - the desktop's calls would time out with nothing stating why. The desktop
 * refuses to spawn an artifact whose manifest records another version (`host_bin.rs`), so an
 * artifact older than this build is reported instead of half-worked.
 *
 * 3 adds the MCP definition writes (`mcp_upsert`, `mcp_remove`), so the settings page can define
 * servers rather than only toggle the ones other tools defined.
 *
 * 4 adds the memory-catalog read (`memory_catalog`), and 5 the conversation delete
 * (`session_delete`), the one command that removes a transcript instead of only ending a screen's
 * use of it.
 *
 * 6 adds the approval-mode read and write (`approval_mode` / `approval_mode_set`), so the desktop
 * can report and change the mode the engine judges tool calls by instead of only observing it.
 * (The settings card that made that a choice was removed on 2026-10-07 - this application runs the
 * mode it settles on, `yolo`, and converges the engine onto it at every warm - so the pair is now
 * that convergence's own read and write rather than a page's. The command table is unchanged by
 * that removal, which is why no later version records it.)
 *
 * 7 adds the forwarded child-session event (`subagent_event`): a `task` child's own events, which
 * the desktop draws the child's live turn from. A frame vocabulary change travels the same way a
 * command change does - an artifact from before it would drop those frames as unknown, and a
 * desktop that never received one would show a running child as a blank screen.
 *
 * 8 adds conversation branching (`session_branch_points` / `session_branch`): the messages a
 * conversation can branch from, and the branch itself, which the engine performs by rewriting the
 * open session onto a new file with the old one as its parent. Both are session-level commands, so
 * an artifact from before them would absorb the calls in the unknown-frame branch and the desktop
 * would wait on an answer nothing was going to send.
 *
 * 9 was an intermediate shape of the same feature (`session_navigate`, a leaf move inside the
 * conversation being read); 10 replaces it with `session_branch_from`, which starts a conversation
 * of its own continuing from that entry and leaves the one being read whole. The command table
 * changed, so the version does too: an artifact built for 9 would answer 9's semantics to a caller
 * asking for 10's, which is exactly what a version is for.
 *
 * 11 adds the automatic-compaction switch (`compaction_status` / `compaction_set_enabled`), so the
 * settings page can report and change whether the engine compacts a filling context by itself.
 *
 * 12 adds `commit_message`: the review panel asks the engine's own commit pipeline for a conventional
 * message drafted from the staged tree. A model call, so it is answered off the read loop like the
 * catalogue read is.
 *
 * 13 adds the plugin-management commands (`plugins_*`, `marketplaces_*`): the installed set and its
 * per-plugin settings, the install/uninstall/enable/upgrade writes, and the marketplace registry's
 * own list/add/remove/update. An artifact from before them would absorb every one of those frames in
 * the unknown-frame branch, so the desktop's plugin page would wait on answers nothing was going to
 * send; the writes are the sharp end of that, because a version that never saw them cannot even
 * report that it refused one.
 *
 * 14 adds the plugin engine diagnostic (`plugins_engine`): the engine version, the protocol and the
 * external toolchain an install needs (`bun`/`git`/`npm`, probed in the host process). A page that
 * asks an older artifact for it would otherwise wait on an answer nothing was going to send, and
 * the plugin page needs those facts to tell "this plugin is broken" from "this machine cannot
 * install plugins at all".
 *
 * 15 reshapes the desktop page lists: `omp.desktop.panels` / `views` / `settingsDestinations` /
 * `sidebarTabs` are objects (id, localised title, entry, order, panel size) rather than bare id
 * strings, and `engines.ompDesktop` is evaluated instead of only reported. The command table is
 * unchanged, but the payload is not: an artifact from before this version would fail to read the
 * rows at all, which is exactly the pairing this number exists to keep honest.
 *
 * 16 adds the two provider-credential commands (`provider_key_set` / `provider_key_clear`, spec
 * §13.3): the desktop's own keyring-backed key pushed into the *running* engine as an in-memory
 * runtime override, and its removal. Both are new commands, so an artifact from before them would
 * absorb them in the unknown-frame branch and the key the desktop holds would never reach the
 * engine it was set for - the same silence every command addition above was versioned for.
 *
 * 17 adds the global-rules pair (`rules_read` / `rules_write`): the engine's *user-scope* sticky
 * rules file (`<agentDir>/RULES.md`), read whole for the settings page and replaced whole from it.
 * Both are new commands, and the write is a file write this host performs itself rather than an
 * engine call - the engine has no API for that path - so an artifact from before them would absorb
 * both frames in the unknown-frame branch and the page would sit on a call nothing was ever going
 * to answer. Same silence, same version.
 *
 * The plugin reload's failure count (`plugins_reload`'s `failed`) did **not** earn a version of its
 * own, and this is the reason to keep written down: it is an incremental optional field - the
 * desktop's DTO carries `#[serde(default)]`, so an answer without it parses, and a caller that does
 * not read it loses only the new fact. A version exists to refuse an artifact whose *shape* would be
 * misread, and nothing here changes a shape: bumping would refuse artifacts that are in fact
 * compatible. Version the protocol when a payload's existing fields change meaning or type, not
 * when one more optional field is added.
 *
 * 20 adds the forced stop (`session_force_stop`): the step left when `session_abort` reports that
 * the turn ignored its abort window. The host tears one conversation's record down - the engine's
 * own dispose, which is what reaches the session's background work - and answers with the file the
 * caller reopens. One new command, so an artifact from before it would absorb the frame as unknown
 * and leave a user who pressed "force stop" with a button that did nothing. Same silence as
 * 13/16/17, same version.
 *
 * 21 adds the marketplace catalogue read (`marketplace_plugins`): the entries a registered
 * marketplace offers, which is what the plugin store lists in its public and personal segments. One
 * new command, so an artifact from before it would absorb the frame as an unknown one and the store
 * would open empty - the same silence as 13/16/17/20, same version.
 *
 * 22 adds the host-request pair (`terminal_request` → `session_terminal_response`): the
 * agent's `workspace_terminal` tool asks the application what the terminals the user has open in a
 * workspace have printed, and types into one. Both directions are command-table entries, so an
 * artifact from before them would absorb the request as an unknown frame and leave the tool waiting
 * on an answer nothing was ever going to send. Same silence as 13/16/17/20/21, same version.
 *
 * 23 extends the `workspace_terminal` request action set with `create`, which starts a background
 * terminal through the desktop's existing PTY service. An older host would reject the action, so the
 * request contract requires a new protocol version.
 *
 * 25 adds `session_rewind` (a user message taken back: the same engine rewrite `session_branch`
 * performs, addressed by entry id or by the message's own timestamp). An older host would absorb it
 * as an unknown command and the rewind would hang on an answer nothing sends - same class as 13.
 *
 * 27 changes what `session_rewind` means and answers: the rewrite is in place (the session keeps
 * its id and file; only its active branch shortens) instead of branching onto a new file. The
 * answer's `sessionId` is now the same one the caller sent, and `sessionFile` / `previousSessionId`
 * are gone with the move. An older desktop would read the unchanged `sessionId` as a branch onto
 * the same file and refuse it (`follow_branch`'s own guard), so the pair is versioned.
 *
 * 28 adds the engine reclaim (`engine_reclaim`): the caches the engine leaves in its own tree - the
 * native addon directories of engine versions that are no longer running. The desktop cannot delete
 * them itself (§5.3: that tree is read-only to everything outside this process), so without the
 * command the settings page's clear can only ever report a fraction of what the user asked it to
 * free. An older host absorbs the frame as unknown and the desktop reports the engine's share as
 * zero.
 *
 * 29 changes what a stop answers. `session_abort` withdraws the reader's queued steer/follow-up
 * messages before aborting and returns them (`restored`), and a turn that outlasts the stop window
 * is no longer a failed call: the answer names it in `remaining` instead of throwing the retired
 * `abort_timeout`. An older desktop would read `aborted:true` as a landed stop and drop the input it
 * never learned about, while an older host throws the code for the same situation - so the pair is
 * versioned rather than left to field tolerance.
 *
 * 30 adds the P1 capability frames (`plugins_session_list` / `plugins_session_get` /
 * `plugins_session_messages` / `plugins_usage_turns` / `plugins_agent_complete` / `plugins_ws_*`),
 * which is how a plugin's `session.read`, `usage.read`, `agent.complete` and `net.websocket` calls
 * reach the data this application already holds. An artifact from before them absorbs each frame in
 * the unknown-frame branch and the calling plugin's bridge call sits until its own budget expires -
 * the same silence as 13/16/17, same version.
 *
 * 32 removed the browser frame vocabulary and its tools. 33 brings the browser back as a
 * session-scoped pair `browser_request` → `session_browser_response`,
 * with the `Browser` and `BrowserPreview` tools. An artifact from 32 would absorb the request frame
 * as unknown and leave the tool waiting until its own budget, so the pair is versioned like every
 * addition before it.
 *
 * 34 adds the local-configuration import (`omp_import_scan` / `omp_import_apply`): another omp
 * installation's roles, provider keys, custom providers, MCP servers and skills, read from its agent
 * directory and copied additively. Both are new commands, so an artifact from before them would
 * absorb the frames as unknown and the dialog would wait on an answer nothing was going to send -
 * the same silence as 13/16/17, same version.
 *
 * 35 adds the MCP source import (`mcp_import_scan` / `mcp_import_apply`): the MCP servers Claude
 * Code, Codex, omp and the legacy pi layout define in the user's real profile. New commands again,
 * and the same silence for an artifact that predates them.
 *
 * 36 adds `compaction_set_options`: the two idle switches under the compaction card
 * (`compaction.idleEnabled`, `recap.enabled`), which `compaction_status` now also reports. A new
 * command, so a host built before it would absorb the frame as unknown while the settings page
 * waited on an answer - the same class as 35.
 *
 * 37 adds `provider_keys_set`: a provider's rotation pool, handed to the running host as in-memory
 * credentials. An artifact from before it would absorb the new frame as unknown and keep serving
 * the one key it was started with. `provider_key_clear` no longer takes an environment name; the
 * host decides the variable from the spawn allow-list.
 *
 * 38 widens `session_delete` to take the routing id `session.read` publishes as well as the
 * transcript path this desktop's own delete names (`session.rename` rides `session_set_name`,
 * which already carries both). An artifact from before 38 resolves `sessionFile`, finds none, and
 * answers a delete as an unreadable request.
 *
 * 39 adds the `ask` tool's form dialog: engine 18.18.3 replaced `questions[]` with one HTML form
 * (`{ html }`) and prefers `ui.formDialog`, so the host answers with a `form` request carrying the
 * parsed document and the desktop answers with per-control `answers` instead of `kind` + `results`.
 * An artifact from before 39 would absorb the `form` frame and leave the tool waiting.
 *
 * 40 adds the plugin-management parity commands (`plugins_install_preview`, `plugins_features_set`,
 * `plugins_doctor`, `plugins_auto_update`, `extensions_list`, `extensions_set`) plus the `local` and
 * `force` arguments on existing ones - the same class as 35.
 *
 * 41 carries SDK 19.1's run lifecycle: `agent_pause` with `yielded`/`awaiting` per stopped loop, and
 * an `agent_end` without its old flags; an older artifact would hold a turn open across a pause.
 *
 * 42 adds the provider sign-in commands (`provider_login_list` / `provider_login_start` /
 * `provider_login_code` / `provider_login_cancel` / `provider_logout`). Engine 19.4.10 introduced
 * `google-ai-ultra`, a provider whose only credential is an OAuth sign-in, and the desktop had no
 * caller for any of the engine's login flows: a keyless provider could not be authenticated from
 * this window at all. An artifact from before 42 absorbs all five frames as unknown ones, so the
 * page's sign-in waits on an answer nothing sends - the same silence as 13/16/17, same version.
 */
export const PROTOCOL_VERSION = 42
