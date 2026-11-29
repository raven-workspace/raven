// Shared by build.rs, which writes the ACL from it, and lib.rs's tests, which check the result. Included with
// `include!`, so it is plain items with no `use`.

/// The commands `generate_handler!` registers, in its order: those outside the terminal, then the terminal's.
fn registered_commands(lib: &str) -> (Vec<String>, Vec<String>) {
    let start = lib.find("generate_handler![").expect("generate_handler! in src/lib.rs");
    let handlers = &lib[start..];
    let handlers = &handlers[..handlers.find("])").expect("the end of generate_handler!")];
    let (mut app, mut terminal) = (Vec::new(), Vec::new());
    let mut terminal_only = false;
    for line in handlers.lines().skip(1).map(str::trim) {
        // A debug-only terminal command is still the terminal's: its permission exists in a release build too, where
        // nothing is registered under it.
        if line == "#[cfg(feature = \"terminal\")]" || line == "#[cfg(all(feature = \"terminal\", debug_assertions))]" {
            terminal_only = true;
        } else if let Some(path) = line.strip_suffix(',') {
            let name = path.rsplit("::").next().unwrap_or(path).to_owned();
            if std::mem::take(&mut terminal_only) { terminal.push(name) } else { app.push(name) }
        } else {
            assert!(line.is_empty(), "generate_handler! wants one command per line, not {line:?}");
        }
    }
    (app, terminal)
}
