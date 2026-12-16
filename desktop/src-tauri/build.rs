// Only lgtm's own commands are callable from the page, each granted by name in capabilities/default.json.
const COMMANDS: &[&str] = &[
    "gh_token", "integrations", "jira_issue", "job_log", "slack_status", "slack_notify", "slack_post", "slack_done", "slack_seen", "slack_mark_read", "slack_delete", "agent_session", "slack_request", "slack_asked", "slack_reply", "slack_sent", "save_media", "download_media", "open_media", "copy_media", "slack_channel", "slack_qa", "slack_threads", "review_guide_file",
    "slack_people_get", "slack_people_find", "slack_people_save", "export_settings", "claude_sessions", "clipboard_pr", "copy_text", "set_tray", "self_update", "agent_text", "agent_skill", "agent_mod", "agent_outbox", "archive_session", "agent_update", "cli_install", "cli_login", "search_path", "session_here", "agent_usage", "icon_style", "claude_session", "gh_accounts", "glab_accounts", "glab_token", "agents", "slack_emoji", "jira_move", "jira_statuses", "jira_priorities", "jira_create", "slack_presence", "notify", "menu_keys", "display_prefs",
];

fn main() {
    // The agents' lgtm-review skills live with the UI (app/<agent>-skill.md); the app builds them in from OUT_DIR.
    let manifest = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let app = manifest.parent().unwrap().parent().unwrap().join("app");
    println!("cargo:rerun-if-changed={}", app.display());
    for e in std::fs::read_dir(&app).expect("app/").flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.ends_with("-skill.md") {
            println!("cargo:rerun-if-changed={}", e.path().display());
            std::fs::copy(e.path(), std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join(&name)).expect("skill");
        }
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("failed to build the Tauri app manifest");
}
