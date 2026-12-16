pub mod attempts;
pub mod cleanup;
pub mod findings;
pub mod backup;
pub mod checklist;
pub mod commands;
pub mod credentials;
mod db;
pub mod engagement_files;
pub mod engagements;
pub mod error;
pub mod export;
pub mod extractions;
pub mod host_facts;
pub mod hosts;
pub mod field_manual;
pub mod folder_protection;
pub mod log;
pub mod network;
pub mod notes;
pub mod nvd;
pub mod migrations;
pub mod paths;
mod platform;
pub mod services;
pub mod payload_builds;
pub mod reports;
pub mod tried_pairs;
pub mod tun0;
pub mod settings;
#[cfg(feature = "terminal")]
pub mod terminal;
pub mod terminal_history;
pub mod vault;

use std::sync::Mutex;
use tauri::Manager;

/// Turn core dumps off for this process (RAV-83): a crash must not write the terminal's scrollback, or anything else
/// Raven holds in memory, to disk. The pages holding terminal cells come from the OS unlocked (terminal spec §6,
/// SR-5), so a dump is one place they could land. Only the soft limit: the hard one stays, so a shell Raven starts,
/// which inherits the limit, can still raise it with `ulimit -c` for a tool of its own (0 is already the default soft
/// limit on macOS and Kali). Lowering it always succeeds; a failure is only reported.
pub fn no_core_dumps() {
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: getrlimit writes the struct it's given, and setrlimit reads it.
    let set = unsafe {
        libc::getrlimit(libc::RLIMIT_CORE, &mut limit) == 0 && {
            limit.rlim_cur = 0;
            libc::setrlimit(libc::RLIMIT_CORE, &limit) == 0
        }
    };
    if !set {
        eprintln!("raven: could not turn core dumps off: {}", std::io::Error::last_os_error());
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    no_core_dumps();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(platform::init())
        .setup(|app| {
            let paths = paths::DataPaths::resolve(app.handle())?;
            #[cfg(feature = "terminal")]
            let integration_dir = paths.root.join("shell-integration");
            app.manage(Mutex::new(vault::Vault::new(paths)));
            app.manage(folder_protection::DiskEncryptionState::default());
            app.manage(engagement_files::CloseOuts::default());
            // RAV-118: the disk encryption check, and the engagement folders already on disk kept out of Time Machine.
            // Off the main thread, so a slow `fdesetup` or `tmutil` never holds up the window.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                handle.state::<folder_protection::DiskEncryptionState>().refresh();
                for root in engagements::folder_roots().unwrap_or_default() {
                    for (folder, e) in folder_protection::protect_existing(&root).failed {
                        eprintln!("raven: could not keep {} out of backups: {e}", folder.display());
                    }
                }
            });
            #[cfg(feature = "terminal")]
            {
                let sessions = terminal::ipc::manager(app.handle(), integration_dir);
                app.manage(sessions);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::vault_status,
            commands::vault_create,
            commands::vault_unlock,
            commands::vault_lock,
            commands::vault_lock_and_clear,
            commands::settings_get,
            commands::tun0_address,
            commands::disk_encryption,
            commands::settings_update,
            commands::third_party_notices,
            commands::nvd_lookup,
            commands::backup_now,
            commands::backups_list,
            commands::backup_restore,
            commands::backup_restore_locked,
            commands::field_manual_scan,
            commands::field_manual_latest_mtime,
            commands::field_manual_save,
            commands::field_manual_load,
            commands::engagements_list,
            commands::engagement_get,
            commands::engagement_create,
            commands::engagement_update,
            commands::engagement_set_status,
            commands::engagement_delete,
            commands::engagement_set_msf_host,
            commands::engagement_set_timebox_paused,
            commands::engagement_set_capture,
            commands::engagement_set_clear_terminal_on_lock,
            commands::engagement_folder,
            commands::engagement_close_out_plan,
            commands::engagement_close_out,
            commands::engagement_files_list,
            commands::engagement_files_export,
            commands::hosts_list,
            commands::host_create,
            commands::host_update,
            commands::host_move,
            commands::host_mark_access_reviewed,
            commands::host_set_segment,
            commands::host_dismiss_segment,
            commands::host_set_published_ip,
            commands::host_delete,
            commands::host_sync_board,
            commands::services_list,
            commands::services_list_engagement,
            commands::services_upsert_scan,
            commands::service_create,
            commands::service_update,
            commands::service_confirm,
            commands::service_unconfirm,
            commands::service_delete,
            commands::service_set_verdict,
            commands::host_identity_get,
            commands::host_identity_set,
            commands::vectors_list,
            commands::vector_upsert,
            commands::vector_set_status,
            commands::vector_delete,
            commands::log_list,
            commands::log_create,
            commands::log_update,
            commands::log_by_capture_key,
            commands::log_set_interpreted,
            commands::log_interpreted,
            commands::log_delete,
            commands::log_flag_set_image,
            commands::checklist_list,
            commands::checklist_put,
            commands::checklist_apply_cover,
            commands::checklist_apply_facts,
            commands::checklist_apply_entry_ticks,
            commands::notes_get,
            commands::notes_list,
            commands::note_save,
            commands::ruled_out_list,
            commands::ruled_out_create,
            commands::ruled_out_delete,
            commands::tunnels_list,
            commands::tunnel_create,
            commands::tunnel_update,
            commands::tunnel_delete,
            commands::hops_list,
            commands::hop_create,
            commands::hop_update,
            commands::hop_delete,
            commands::credentials_list,
            commands::credential_create,
            commands::same_domains,
            commands::credential_update,
            commands::credential_delete,
            commands::credential_crack,
            commands::credential_set_crack_status,
            commands::credential_convert_to_access,
            commands::usernames_list,
            commands::username_create,
            commands::username_delete,
            commands::cred_attempts_list,
            commands::cred_attempts_upsert,
            commands::cred_attempt_delete,
            commands::cred_attempts_rekey,
            commands::payload_builds_list,
            commands::report_get_or_create,
            commands::report_update,
            commands::report_export,
            commands::report_sections_list,
            commands::report_section_upsert,
            commands::report_section_save,
            commands::report_sections_save,
            commands::report_sections_reorder,
            commands::report_section_delete,
            commands::payload_build_record,
            commands::tried_pairs_list,
            commands::tried_pairs_upsert,
            commands::tried_pair_delete,
            commands::tried_pair_promote,
            commands::extraction_save,
            commands::extraction_file,
            commands::extraction_finish,
            commands::extraction_get,
            commands::extractions_list,
            commands::extraction_undo,
            commands::findings_list,
            commands::finding_create,
            commands::finding_update,
            commands::finding_delete,
            commands::finding_files_list,
            commands::finding_file_create,
            commands::finding_file_update,
            commands::finding_file_delete,
            commands::failed_attempts_list,
            commands::failed_attempt_create,
            commands::failed_attempt_update,
            commands::failed_attempt_delete,
            commands::access_grants_list,
            commands::access_grant_create,
            commands::access_grant_delete,
            commands::attachment_get,
            commands::engagements_progress,
            commands::cleanup_list,
            commands::cleanup_create,
            commands::cleanup_update,
            commands::cleanup_set_removed,
            commands::cleanup_dismiss,
            commands::interface_dismissals_list,
            commands::interface_dismiss,
            commands::subnets_list,
            commands::subnet_set,
            commands::subnet_dismiss_name,
            commands::nat_accept,
            commands::cleanup_delete,
            commands::cleanup_counts,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_spawn,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_list,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_attach,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_write,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_resize,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_close,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_finished_pending,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_finished_ack,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_variables_set,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_variables_get,
            #[cfg(feature = "terminal")]
            terminal::ipc::terminal_snapshot,
            #[cfg(all(feature = "terminal", debug_assertions))]
            terminal::ipc::terminal_screen_rows,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            // Quitting wipes every session's scrollback (SR-5): each screen is dropped, and zeroised, on its session's
            // own thread before the process goes.
            if let tauri::RunEvent::Exit = event {
                #[cfg(feature = "terminal")]
                terminal::ipc::shutdown(_app);
            }
        });
}

#[cfg(test)]
mod tests {

    #[test]
    fn core_dumps_are_off_for_the_process() {
        super::no_core_dumps();
        let mut limit = libc::rlimit { rlim_cur: 1, rlim_max: 1 };
        // SAFETY: getrlimit writes the struct it's given.
        assert_eq!(unsafe { libc::getrlimit(libc::RLIMIT_CORE, &mut limit) }, 0);
        assert_eq!(limit.rlim_cur, 0);
    }
    /// SR-1 covers dev builds too: until the cutover the terminal runs only under `tauri dev`, so both policies
    /// must exist and neither may let scripts run inline or through eval. `script-src*` directives fall back to
    /// `default-src`, so all of them are checked. The dev server sends `devCsp` (see `src/engines/devServerCsp.ts`).
    #[test]
    fn csp_is_locked_down() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let security = &conf["app"]["security"];
        for key in ["csp", "devCsp"] {
            let csp = security[key].as_str().unwrap_or_else(|| panic!("{key} is missing"));
            for d in ["default-src 'self'", "base-uri 'self'", "form-action 'none'", "object-src 'none'"] {
                assert!(csp.contains(d), "{key} is missing {d}: {csp}");
            }
            for directive in csp.split(';').map(str::trim) {
                let mut sources = directive.split_whitespace();
                let Some(name) = sources.next() else { continue };
                if name != "default-src" && !name.starts_with("script-src") {
                    continue;
                }
                for unsafe_source in ["'unsafe-inline'", "'unsafe-eval'"] {
                    assert!(!sources.clone().any(|s| s == unsafe_source), "{key}'s {name} allows {unsafe_source}: {csp}");
                }
            }
        }
    }

    include!("../build/registered_commands.rs");

    /// The quoted names between `start` and the next `end` in `text`.
    fn quoted(text: &str, start: &str, end: &str) -> Vec<String> {
        let from = text.find(start).unwrap_or_else(|| panic!("no {start}")) + start.len();
        let block = &text[from..from + text[from..].find(end).unwrap()];
        block.split('"').skip(1).step_by(2).map(str::to_owned).collect()
    }

    /// SR-1: with the app's ACL manifest (build.rs), a command the capability doesn't allow by name can't be called.
    /// build.rs writes `permissions/app.toml` from `generate_handler!`; this checks that every command landed in the
    /// right set and that the capability grants both.
    #[test]
    fn every_command_is_in_the_acl_manifest_and_allowed_by_the_capability() {
        let (app, terminal) = registered_commands(include_str!("lib.rs"));
        assert!(app.len() > 100, "parsed {} commands", app.len());
        assert_eq!(
            terminal,
            [
                "terminal_spawn",
                "terminal_list",
                "terminal_attach",
                "terminal_write",
                "terminal_resize",
                "terminal_close",
                "terminal_finished_pending",
                "terminal_finished_ack",
                "terminal_variables_set",
                "terminal_variables_get",
                "terminal_snapshot",
                "terminal_screen_rows"
            ]
        );

        let sets = include_str!("../permissions/app.toml");
        let allow = |names: &[String]| -> Vec<String> {
            names.iter().map(|name| format!("allow-{}", name.replace('_', "-"))).collect()
        };
        // After each set's identifier: its description, then its permissions.
        assert_eq!(quoted(sets, "identifier = \"app-commands\"", "]")[1..], allow(&app));
        assert_eq!(quoted(sets, "identifier = \"terminal-commands\"", "]")[1..], allow(&terminal));

        let capability: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let granted: Vec<&str> = capability["permissions"].as_array().unwrap().iter().filter_map(|p| p.as_str()).collect();
        assert!(granted.contains(&"app-commands") && granted.contains(&"terminal-commands"), "{granted:?}");
    }
}
