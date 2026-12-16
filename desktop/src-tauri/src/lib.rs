// lgtm as a macOS app: the review UI (app/dist) in a window, with the local server's routes as commands that run
// the same CLIs. See openspec/changes/add-desktop-app.
mod cli;
mod commands;
mod config;

use std::process::Command;
use std::sync::mpsc;
use std::time::Duration;

/// Apps started from Finder or the Dock get a bare PATH without Homebrew, so `gh`, `slackcli` and `acli` aren't
/// found. Take the PATH the user's terminal has: an interactive login shell's, so ~/.zshrc counts (where Claude Code's
/// installer puts ~/.local/bin, and nvm its Node), its own output before ours skipped. Falling back to Homebrew's usual
/// directories if the shell is slow or fails. Asking the shell takes 100ms or more at every launch, so the answer is
/// kept (~/Library/Caches/com.bukuwarung.lgtm/login-path-i): later launches use it at once and ask again in the
/// background for the next one (a PATH changed since applies from then).
fn adopt_login_path() {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let ask = move || -> Option<String> {
        let o = Command::new(&shell).args(["-ilc", "printf '\\n@lgtm-path@%s' \"$PATH\""]).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output().ok()?;
        let out = String::from_utf8_lossy(&o.stdout);
        out.rsplit_once("@lgtm-path@").map(|(_, p)| p.trim().to_string()).filter(|p| o.status.success() && !p.is_empty())
    };
    let keep = |path: &str| {
        if let Some(k) = kept_file() {
            let _ = std::fs::create_dir_all(k.parent().unwrap()).and_then(|_| std::fs::write(k, path));
        }
    };
    if let Some(path) = kept_file().and_then(|k| std::fs::read_to_string(k).ok()).filter(|p| !p.trim().is_empty()) {
        std::env::set_var("PATH", with_local_bin(path));
        std::thread::spawn(move || ask().map(|p| keep(&p)));
        return;
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let p = ask();
        p.as_deref().map(keep); // kept even when it came too late for this launch: the next one has it
        let _ = tx.send(p);
    });
    let path = match rx.recv_timeout(Duration::from_secs(3)) {
        Ok(Some(p)) => p,
        _ => format!("/opt/homebrew/bin:/usr/local/bin:{}", std::env::var("PATH").unwrap_or_default()),
    };
    std::env::set_var("PATH", with_local_bin(path));
}
/// ~/.local/bin on the PATH whatever the shell says: Claude Code's installer puts `claude` there (lgtm's Install button
/// too) and leaves the PATH to you.
fn with_local_bin(path: String) -> String {
    let local = format!("{}/.local/bin", std::env::var("HOME").unwrap_or_default());
    if path.split(':').any(|d| d == local) { path } else { format!("{path}:{local}") }
}
fn kept_file() -> Option<std::path::PathBuf> {
    Some(std::path::PathBuf::from(std::env::var_os("HOME")?).join("Library/Caches/com.bukuwarung.lgtm/login-path-i")) // -i: a new name, so a PATH kept from a login shell alone isn't used
}

/// The GitHub CLI's token, read on every call so `gh auth login` / `gh auth switch` apply on reload; `user`, the
/// account Settings → Accounts picked (none: gh's active one).
#[tauri::command]
async fn gh_token(user: Option<String>) -> Result<String, String> {
    commands::gh_token_of(user.as_deref().unwrap_or(""))
}

/// The menu bar. Custom items reach the UI as a "menu" event carrying the item's id (main.tsx handles them); the
/// predefined ones (Edit, Window) are macOS's own.
fn menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem as P, Submenu};
    let item = |id: &str, text: &str, keys: Option<&str>| MenuItem::with_id(app, id, text, true, keys);
    let key = |action: &str, text: &str| MenuItem::with_id(app, format!("key:{action}"), text, false, None::<&str>);
    let sep = || P::separator(app);
    // macOS fills the Window menu (Fill, Center, Move & Resize, the window list) once it knows which menu that is.
    let window = Submenu::with_items(app, "Window", true, &[&P::minimize(app, None)?, &P::maximize(app, None)?, &sep()?, &P::bring_all_to_front(app, None)?])?;
    #[cfg(target_os = "macos")]
    window.set_as_windows_menu_for_nsapp()?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "LGTM",
                true,
                &[
                    &P::about(app, None, Some(AboutMetadata {
                        name: Some("LGTM".into()),
                        version: Some(app.package_info().version.to_string()),
                        short_version: Some(String::new()), // no "(0.16.0)" after the version: the build number is the same
                        credits: Some("Say LGTM and mean it.\ngithub.com/bukuwarung/lgtm".into()),
                        copyright: Some("© 2026 PT Buku Usaha Digital · MIT License".into()),
                        ..Default::default()
                    }))?,
                    &sep()?,
                    &item("settings", "Settings…", Some("CmdOrCtrl+,"))?,
                    &sep()?,
                    &P::hide(app, None)?,
                    &P::hide_others(app, None)?,
                    &P::show_all(app, None)?,
                    &sep()?,
                    &P::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &item("palette", "Go to…", Some("CmdOrCtrl+K"))?,
                    &item("review-mode", "Start Review Mode", Some("CmdOrCtrl+Shift+R"))?,
                    &sep()?,
                    &P::close_window(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &P::undo(app, None)?,
                    &P::redo(app, None)?,
                    &sep()?,
                    &P::cut(app, None)?,
                    &P::copy(app, None)?,
                    &P::paste(app, None)?,
                    &P::select_all(app, None)?,
                    &sep()?,
                    &item("find", "Find…", Some("CmdOrCtrl+F"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[
                    &item("home", "Home", Some("CmdOrCtrl+Shift+H"))?,
                    &item("back", "Back", Some("CmdOrCtrl+["))?,
                    &item("forward", "Forward", Some("CmdOrCtrl+]"))?,
                    &item("recent", "Recently Viewed", Some("CmdOrCtrl+Y"))?,
                    &sep()?,
                    &item("refresh", "Refresh", Some("CmdOrCtrl+R"))?,
                    &item("reload", "Reload LGTM", Some("CmdOrCtrl+Alt+R"))?,
                    &sep()?,
                    &item("inbox", "Inbox", Some("CmdOrCtrl+Shift+I"))?,
                    &item("toggle-prs", "Show or Hide the List", Some("CmdOrCtrl+Shift+L"))?,
                    &item("approved-only", "Approved, Not Merged", Some("CmdOrCtrl+Shift+A"))?,
                    &item("changes-only", "Changes Requested, Not Updated", Some("CmdOrCtrl+Shift+C"))?,
                    &key("index", "Show or Hide the Index")?,
                    &sep()?,
                    &key("whitespace", "Ignore Whitespace")?, &key("threads", "Show or Hide Threads")?, &key("myThreads", "Your Threads")?,
                    &key("ownFiles", "Only Files You Own")?, &key("githubDev", "Open in github.dev")?,
                    &sep()?,
                    &item("text-bigger", "Bigger Text", Some("CmdOrCtrl+="))?,
                    &item("text-smaller", "Smaller Text", Some("CmdOrCtrl+-"))?,
                    &item("text-reset", "Actual Size", Some("CmdOrCtrl+0"))?,
                    &sep()?,
                    &P::fullscreen(app, None)?,
                ],
            )?,
            // The review page's actions, each with its key from Settings → Keyboard shortcuts (set by the page:
            // commands.rs menu_keys) and greyed out off a PR. Picking one presses that key for you.
            &Submenu::with_items(
                app,
                "Go",
                true,
                &[
                    &key("nextFile", "Next File")?, &key("prevFile", "Previous File")?, &key("nextUnviewed", "Next Unviewed File")?,
                    &sep()?,
                    &key("nextChange", "Next Change")?, &key("prevChange", "Previous Change")?,
                    &key("nextThread", "Next Thread")?, &key("prevThread", "Previous Thread")?, &key("agentDraft", "Next Agent Draft")?,
                    &sep()?,
                    &key("docCode", "Specs ↔ Code")?, &key("usages", "Where It's Used")?,
                    &sep()?,
                    &key("prevCommit", "Previous Commit")?, &key("nextCommit", "Next Commit")?, &key("newCommits", "Commits Since Your Review")?,
                    &sep()?,
                    &key("nextPR", "Next in the List")?, &key("prevPR", "Previous in the List")?,
                    &key("stackPrev", "Previous in the Stack")?, &key("stackNext", "Next in the Stack")?,
                    &key("skip", "Skip (Review Mode)")?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Review",
                true,
                &[
                    &key("finish", "Finish Review…")?, &key("approve", "Approve…")?,
                    &sep()?,
                    &key("viewed", "Mark File Viewed")?, &key("fileComment", "Comment on File…")?, &key("comment", "Comment on Line…")?,
                    &key("quoteReply", "Quote in a Reply")?, &key("react", "React with Thumbs Up")?, &key("editComment", "Edit Your Comment…")?,
                    &sep()?,
                    &key("merge", "Merge…")?, &key("prActions", "Close, Reopen or Draft…")?, &key("ready", "Ready for Review")?,
                    &key("updateBranch", "Update Branch")?, &key("rerun", "Re-run Checks")?, &key("rerunDebug", "Re-run Checks with Debug Logging")?, &key("changeBase", "Change Base…")?, &key("revertCommit", "Revert Commit…")?, &key("cherryPick", "Cherry-pick…")?,
                    &key("fixedAll", "Reply \"Fixed in\" and Resolve")?,
                    &sep()?,
                    &key("askReview", "Ask for a Review…")?, &key("assign", "Assign…")?, &key("milestone", "Milestone…")?, &key("subscribe", "Subscribe or Unsubscribe")?,
                    &key("lock", "Lock or Unlock Conversation")?,
                    &sep()?,
                    &key("agents", "Coding Agents…")?, &key("agentSession", "Agent Review Session")?, &key("askQa", "Ask QA…")?,
                ],
            )?,
            &window,
            &Submenu::with_items(
                app,
                "Help",
                true,
                &[&item("shortcuts", "Keyboard Shortcuts", None)?, &sep()?, &item("help", "LGTM on GitHub", None)?, &item("diagnostics", "Copy Diagnostics", None)?],
            )?,
        ],
    )
}

/// The menu bar's own items get SF Symbols, as macOS gives its standard ones (Copy, Minimize…); matched by title.
#[cfg(target_os = "macos")]
fn menu_symbols() {
    use objc2_app_kit::{NSApplication, NSImage, NSMenu};
    use objc2_foundation::{MainThreadMarker, NSString};
    const SYMBOLS: &[(&str, &str)] = &[
        ("Settings…", "gearshape"), ("Go to…", "text.magnifyingglass"), ("Start Review Mode", "play.circle"), ("Find…", "magnifyingglass"),
        ("Home", "house"), ("Back", "chevron.backward"), ("Forward", "chevron.forward"), ("Recently Viewed", "clock.arrow.circlepath"),
        ("Refresh", "arrow.clockwise"), ("Reload LGTM", "arrow.clockwise.circle"), ("Inbox", "tray"),
        ("Show or Hide the List", "sidebar.left"), ("Approved, Not Merged", "checkmark.seal"), ("Changes Requested, Not Updated", "exclamationmark.bubble"), ("Show or Hide the Index", "list.bullet.indent"), ("Ignore Whitespace", "space"),
        ("Show or Hide Threads", "text.bubble"), ("Your Threads", "person.bubble"), ("Only Files You Own", "person.crop.square"),
        ("Open in github.dev", "chevron.left.forwardslash.chevron.right"),
        ("Bigger Text", "textformat.size.larger"), ("Smaller Text", "textformat.size.smaller"), ("Actual Size", "textformat.size"),
        ("Next File", "arrow.down.doc"), ("Previous File", "arrow.up.doc"), ("Next Unviewed File", "eye.slash"),
        ("Next Change", "arrow.down"), ("Previous Change", "arrow.up"), ("Next Thread", "arrow.down.message"), ("Previous Thread", "arrow.up.message"),
        ("Next Agent Draft", "sparkles"), ("Specs ↔ Code", "arrow.left.arrow.right"), ("Where It's Used", "point.3.connected.trianglepath.dotted"),
        ("Previous Commit", "arrow.left.circle"), ("Next Commit", "arrow.right.circle"), ("Commits Since Your Review", "clock"),
        ("Next in the List", "arrow.down.square"), ("Previous in the List", "arrow.up.square"),
        ("Previous in the Stack", "arrow.up.to.line"), ("Next in the Stack", "arrow.down.to.line"),
        ("Skip (Review Mode)", "forward"), ("Finish Review…", "checkmark.seal"), ("Approve…", "checkmark.circle"), ("Mark File Viewed", "eye"),
        ("Comment on File…", "square.and.pencil"), ("Comment on Line…", "plus.bubble"), ("Quote in a Reply", "quote.bubble"),
        ("React with Thumbs Up", "hand.thumbsup"), ("Edit Your Comment…", "pencil"), ("Merge…", "arrow.triangle.merge"),
        ("Close, Reopen or Draft…", "xmark.circle"), ("Ready for Review", "paperplane"), ("Update Branch", "arrow.triangle.pull"), ("Re-run Checks", "arrow.counterclockwise"), ("Re-run Checks with Debug Logging", "ant"),
        ("Change Base…", "arrow.triangle.branch"), ("Revert Commit…", "arrow.uturn.backward"), ("Cherry-pick…", "arrow.right.doc.on.clipboard"), ("Reply \"Fixed in\" and Resolve", "checkmark.bubble"),
        ("Ask for a Review…", "person.crop.circle.badge.questionmark"), ("Assign…", "person.badge.plus"), ("Milestone…", "flag"), ("Subscribe or Unsubscribe", "bell"), ("Lock or Unlock Conversation", "lock"),
        ("Coding Agents…", "cpu"), ("Agent Review Session", "terminal"), ("Ask QA…", "ladybug"),
        ("Keyboard Shortcuts", "keyboard"), ("LGTM on GitHub", "link"), ("Copy Diagnostics", "stethoscope"),
    ];
    fn walk(menu: &NSMenu) {
        for k in 0..menu.numberOfItems() {
            let Some(item) = menu.itemAtIndex(k) else { continue };
            if let Some(sub) = item.submenu() { walk(&sub); continue }
            let title = item.title().to_string();
            if let Some((_, name)) = SYMBOLS.iter().find(|(t, _)| *t == title) {
                item.setImage(NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None).as_deref());
            }
        }
    }
    let Some(mtm) = MainThreadMarker::new() else { return };
    if let Some(menu) = NSApplication::sharedApplication(mtm).mainMenu() { walk(&menu) }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri::Manager;
    adopt_login_path();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init()) // web links open in the default browser
        // Nothing takes lgtm's own page's place (a middle-click, a link dragged onto the window, a page's script): a web
        // link opens in the default browser instead, anything else is stopped. Its own page, PDFs (blob:) and blank frames load.
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("stay")
                .on_navigation(|webview, url| match url.scheme() {
                    "tauri" | "blob" | "about" | "data" => true,
                    "http" | "https" if url.host_str() == Some("tauri.localhost") => true,
                    "http" | "https" | "mailto" => {
                        use tauri_plugin_opener::OpenerExt;
                        let _ = webview.opener().open_url(url.as_str(), None::<&str>);
                        false
                    }
                    _ => false,
                })
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init()) // lgtm://<owner>/<repo>/pull/<n>
        // window size and position, remembered; not whether it shows (it opens hidden: below)
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::VISIBLE).build())
        // The window opens hidden and the page shows it once it has drawn, in its theme (platform.ts), so a dark app
        // never flashes white; if the page can't, it shows anyway after 3 seconds.
        .setup(|app| {
            #[cfg(target_os = "macos")]
            menu_symbols();
            if let Some(w) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    let _ = w.show();
                });
            }
            Ok(())
        })
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .menu(menu)
        .on_menu_event(|app, event| {
            use tauri::Emitter;
            let _ = app.emit("menu", event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            gh_token,
            commands::integrations,
            commands::jira_issue,
            commands::job_log,
            commands::gh_accounts,
            commands::glab_accounts,
            commands::glab_token,
            commands::agents,
            commands::agent_usage,
            commands::session_here,
            commands::slack_emoji,
            commands::jira_move,
            commands::jira_statuses,
            commands::jira_priorities,
            commands::jira_create,
            commands::slack_presence,
            commands::slack_status,
            commands::slack_notify,
            commands::slack_post,
            commands::slack_done,
            commands::slack_seen,
            commands::slack_mark_read,
            commands::slack_delete,
            commands::agent_session,
            commands::slack_request,
            commands::slack_asked,
            commands::slack_reply,
            commands::slack_sent,
            commands::save_media,
            commands::download_media,
            commands::open_media,
            commands::copy_media,
            commands::slack_channel,
            commands::slack_qa,
            commands::slack_threads,
            commands::review_guide_file,
            commands::slack_people_get,
            commands::slack_people_find,
            commands::slack_people_save,
            commands::export_settings,
            commands::claude_sessions,
            commands::clipboard_pr,
            commands::copy_text,
            commands::set_tray,
            commands::menu_keys,
            commands::display_prefs,
            commands::self_update,
            commands::agent_text,
            commands::agent_skill,
            commands::agent_mod,
            commands::agent_outbox,
            commands::archive_session,
            commands::agent_update,
            commands::cli_install,
            commands::cli_login,
            commands::search_path,
            commands::icon_style,
            commands::claude_session,
            commands::notify,
        ])
        .run(tauri::generate_context!())
        .expect("error while running lgtm");
}
