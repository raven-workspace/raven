//! Tauri's ACL for Raven's own commands (SR-1, docs/specs/terminal.md §6). With an app manifest, the webview may
//! call a command only if a capability allows it by name, so `capabilities/default.json` grants the sets in
//! `permissions/app.toml`.
//!
//! The command list is read from `generate_handler!` in `src/lib.rs`, one command per line, so registering a command
//! there is all it takes: this script declares it in the manifest and writes it into its set. A command behind
//! `#[cfg(feature = "terminal")]`, or the terminal's debug-only `#[cfg(all(feature = "terminal", debug_assertions))]`,
//! goes in `terminal-commands`, every other one in `app-commands`. Its permissions exist either way, so the capability
//! needs no feature switch.
//!
//! With the `terminal` feature it also refuses to build unless libghostty-vt comes from Ghostty's source with Raven's
//! patches (`ghostty/*.patch`, RAV-174), so the cell pages go through Raven's allocator: see `check_ghostty_patched`.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

include!("build/registered_commands.rs");

const SETS: &str = "permissions/app.toml";

fn main() {
    println!("cargo:rerun-if-changed=src/lib.rs");
    println!("cargo:rerun-if-changed=build/registered_commands.rs");
    println!("cargo:rerun-if-changed=permissions");
    if std::env::var_os("CARGO_FEATURE_TERMINAL").is_some() {
        check_ghostty_patched();
    }
    let lib = std::fs::read_to_string("src/lib.rs").expect("read src/lib.rs");
    let (app, terminal) = registered_commands(&lib);

    let sets = permission_sets(&app, &terminal);
    // Written only when it changes, so the next build doesn't run this script again for nothing.
    if std::fs::read_to_string(SETS).ok().as_deref() != Some(sets.as_str()) {
        std::fs::write(SETS, sets).expect("write permissions/app.toml");
    }

    let commands: Vec<&'static str> =
        app.into_iter().chain(terminal).map(|name| &*Box::leak(name.into_boxed_str())).collect();
    let commands: &'static [&'static str] = Box::leak(commands.into_boxed_slice());
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("tauri build");
}

/// Written by `scripts/ghostty-source.mjs` into the patched checkout, and copied by CI beside the library it builds
/// from one: the patches applied, which must be today's.
const GHOSTTY_STAMP: &str = ".raven-ghostty-patches";

/// Fails the build unless libghostty-vt is built from a patched checkout. Left alone, libghostty-vt-sys fetches
/// Ghostty's unpatched source and builds that, and the cell pages bypass Raven's allocator without a sound.
///
/// Two ways pass: `GHOSTTY_SOURCE_DIR` names a checkout the script made with today's patches (local builds, through
/// the script), or a `PKG_CONFIG_PATH` folder sits in a prefix CI installed from one (CI, which links its cached copy
/// through libghostty-rs's `pkg-config` feature). The test `cell_pages_come_from_ravens_allocator` checks the result
/// either way.
fn check_ghostty_patched() {
    println!("cargo:rerun-if-changed=ghostty");
    println!("cargo:rerun-if-env-changed=GHOSTTY_SOURCE_DIR");
    println!("cargo:rerun-if-env-changed=PKG_CONFIG_PATH");
    let expected = ghostty_patches();
    let matches = |stamp: PathBuf| {
        let Ok(found) = std::fs::read_to_string(&stamp) else { return false };
        // Only a stamp that exists: cargo reruns a build script on every build while a path it watches is missing.
        println!("cargo:rerun-if-changed={}", stamp.display());
        found == expected
    };
    if let Some(source) = std::env::var_os("GHOSTTY_SOURCE_DIR") {
        if matches(Path::new(&source).join(GHOSTTY_STAMP)) {
            return;
        }
        panic!(
            "GHOSTTY_SOURCE_DIR ({}) isn't Ghostty with today's patches from src-tauri/ghostty (RAV-174). Let the \
             script make it: `npm run test:rust`, or from src-tauri `node ../scripts/ghostty-source.mjs -- cargo \
             <command> --features terminal`.",
            Path::new(&source).display()
        );
    }
    let installed = std::env::var_os("PKG_CONFIG_PATH").is_some_and(|paths| {
        std::env::split_paths(&paths)
            .any(|dir| dir.parent().and_then(Path::parent).is_some_and(|prefix| matches(prefix.join(GHOSTTY_STAMP))))
    });
    assert!(
        installed,
        "the terminal feature builds libghostty-vt from Ghostty with Raven's patches (src-tauri/ghostty, RAV-174). \
         Run cargo through the script, which checks out the patched source and sets GHOSTTY_SOURCE_DIR: \
         `npm run test:rust` or `npm run tauri:overhaul`, or from src-tauri `node ../scripts/ghostty-source.mjs -- \
         cargo <command> --features terminal`."
    );
}

/// The patches as the script stamps them: each file's name and contents, in name order.
fn ghostty_patches() -> String {
    let mut names: Vec<String> = std::fs::read_dir("ghostty")
        .expect("read src-tauri/ghostty")
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| name.ends_with(".patch"))
        .collect();
    names.sort();
    let patches: Vec<String> = names
        .iter()
        .map(|name| {
            let text = std::fs::read_to_string(Path::new("ghostty").join(name)).expect("read a Ghostty patch");
            format!("{name}\n{text}")
        })
        .collect();
    patches.join("\n")
}

/// `permissions/app.toml`: an `allow-` permission per command, grouped into the two sets.
fn permission_sets(app: &[String], terminal: &[String]) -> String {
    let mut out = String::from(
        "# Generated by build.rs from generate_handler! in src/lib.rs: don't edit it, register the command there.\n\
         # Raven's own commands, allowed by name (SR-1), grouped for capabilities/default.json.\n",
    );
    for (identifier, description, names) in [
        ("app-commands", "Every Raven command outside the terminal.", app),
        (
            "terminal-commands",
            "The terminal's commands: spawn, write, resize and close, list and attach for a reloaded webview, finished_pending and finished_ack for Capture, variables_set and variables_get for the shell variables Capture remembers, snapshot for a proof screenshot drawn off screen, and screen_rows for the emulator check in debug builds.",
            terminal,
        ),
    ] {
        let _ = write!(out, "\n[[set]]\nidentifier = \"{identifier}\"\ndescription = \"{description}\"\npermissions = [\n");
        for name in names {
            let _ = writeln!(out, "  \"allow-{}\",", name.replace('_', "-"));
        }
        out.push_str("]\n");
    }
    out
}
