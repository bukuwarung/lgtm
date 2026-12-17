// The local server's routes (app/bin/lgtm.mjs) as app commands: same CLIs, same inputs, same validation, same
// results. Keep the two in step when either changes.
use crate::cli::{last_line, parse_json, plain, run, run_env, SECONDS_30};
use crate::config;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).unwrap()
}
const PR_REF: &str = r"^[\w.:-]+(/[\w.-]+)+#\d+$"; // owner/repo#12, or a GitLab MR: host/group/…/project#12
// A GitHub login, or a GitLab person as login@host (so a GitLab name never reaches a GitHub person's Slack).
const LOGIN: &str = r"^([\w-]{1,39}|[A-Za-z0-9_.-]{1,255}@[A-Za-z0-9.:-]{1,253})$";
const MENTION: &str = r"<@gh:([A-Za-z0-9_.-]{1,255}@[A-Za-z0-9.:-]{1,253}|[A-Za-z0-9-]{1,39}|\*)>";
/// Where a PR's own page is, for finding it in Slack messages: github.com's, or the GitLab MR's.
fn pr_page(repo: &str, n: &str) -> String {
    if repo.split('/').next().is_some_and(|h| h.contains('.')) { format!("{repo}/-/merge_requests/{n}") } else { format!("github.com/{repo}/pull/{n}") }
}
const SLACK_ID: &str = r"^U[A-Z0-9]{6,}$";
const EMAIL: &str = r"^[^\s@-][^\s@]*@[^\s@]+$";
// User ID, @handle or email: the forms slackcli resolves to a person. Also keeps flags out of the argument.
const SLACK_TARGET: &str = r"^(U[A-Z0-9]+|@[\w.-]+|[^\s@-][^\s@]*@[^\s@]+)$";

fn dry_run() -> bool {
    std::env::var("LGTM_SLACK_DRY_RUN").as_deref() == Ok("1")
}

// --- slackcli ---

struct Slack {
    ok: bool,
    stdout: String,
    error: String,
}

/// With --json, slackcli puts one JSON error object on the last stderr line: { "error": { "message", "hint" } }.
fn slack_error(stderr: &str) -> String {
    let last = last_line(stderr);
    match serde_json::from_str::<Value>(&last).ok().and_then(|v| v.get("error").cloned()) {
        Some(e) => {
            let msg = e["message"].as_str().unwrap_or("").to_string();
            match e["hint"].as_str() {
                Some(h) if !h.is_empty() => format!("{msg} ({h})"),
                _ => msg,
            }
        }
        None => last,
    }
}

fn slackcli(args: &[&str], input: Option<&str>) -> Slack {
    let o = run("slackcli", args, input, SECONDS_30);
    if o.missing {
        return Slack { ok: false, stdout: String::new(), error: "slackcli is not installed (brew install shaharia-lab/tap/slackcli)".into() };
    }
    let error = if o.ok { String::new() } else { slack_error(&o.stderr) };
    Slack { ok: o.ok, stdout: o.stdout, error }
}

// --- acli ---

fn acli(args: &[&str]) -> Result<String, String> {
    let o = run("acli", args, None, SECONDS_30);
    if o.missing {
        return Err("acli is not installed (brew install atlassian/homebrew-acli/acli)".into());
    }
    if !o.ok {
        let text = if o.stderr.trim().is_empty() { &o.stdout } else { &o.stderr };
        return Err(last_line(text).trim_start_matches("✗ Error: ").to_string());
    }
    Ok(o.stdout)
}

// Asked once per run: the workspace / site URLs only change with a new sign-in.
fn cached(cell: &'static OnceLock<Mutex<Option<String>>>, load: impl FnOnce() -> Option<String>) -> Option<String> {
    let m = cell.get_or_init(|| Mutex::new(None));
    let mut v = m.lock().unwrap();
    if v.is_none() {
        *v = load();
    }
    v.clone()
}
static SLACK_URL: OnceLock<Mutex<Option<String>>> = OnceLock::new(); // https://<workspace>.slack.com/
static SLACK_PROFILES: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new(); // Slack user → { name, image }

/// The workspace's custom emoji, name → image (an alias → ":its-name:", for the page to look up); the server's slackEmoji().
#[tauri::command]
pub async fn slack_emoji() -> Value {
    let r = slackcli(&["emoji", "list", "--json"], None);
    let all = if r.ok { parse_json(&r.stdout).map(|v| v["emoji"].clone()).unwrap_or(Value::Null) } else { Value::Null };
    let mut out = Map::new();
    for e in all.as_array().into_iter().flatten() {
        let (Some(name), alias) = (e["name"].as_str(), e["alias_for"].as_str()) else { continue };
        let v = if e["is_alias"] == json!(true) { alias.map(|a| format!(":{a}:")) } else { e["url"].as_str().map(String::from) };
        if let Some(v) = v {
            out.insert(name.to_string(), json!(v));
        }
    }
    Value::Object(out)
}

/// A Slack user's name and picture (a user ID, @handle or email), looked up once a run.
fn slack_profile(user: &str) -> Option<Value> {
    if !re(SLACK_TARGET).is_match(user) {
        return None;
    }
    let cache = SLACK_PROFILES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(v) = cache.lock().unwrap().get(user) {
        return Some(v.clone());
    }
    let r = slackcli(&["users", "info", user, "--json"], None);
    let u = if r.ok { parse_json(&r.stdout)? } else { return None };
    let u = if u["user"].is_object() { &u["user"] } else { &u };
    let p = &u["profile"];
    let name = [&p["display_name"], &p["real_name"], &u["real_name"], &u["name"]].into_iter().find_map(|v| v.as_str().filter(|s| !s.is_empty()));
    let v = json!({ "id": u["id"], "name": name, "image": p["image_72"].as_str().or(p["image_48"].as_str()) });
    cache.lock().unwrap().insert(user.to_string(), v.clone());
    Some(v)
}
static JIRA_SITE: OnceLock<Mutex<Option<String>>> = OnceLock::new(); // https://<site>.atlassian.net

// --- integrations (Settings → Accounts) ---

#[tauri::command]
pub async fn integrations() -> Value {
    let slack = std::thread::spawn(|| {
        let r = slackcli(&["auth", "whoami", "--json"], None);
        let d = if r.ok { parse_json(&r.stdout).unwrap_or(Value::Null) } else { Value::Null };
        // canSchedule: Slack schedules messages for app sign-ins, not a browser's.
        let can = d["auth_type"].as_str().is_some_and(|t| t != "browser");
        json!({ "ok": r.ok, "error": if r.ok { Value::Null } else { r.error.into() }, "who": d["user"], "team": d["workspace_id"], "canSchedule": can })
    });
    let jira = match acli(&["jira", "auth", "status"]) {
        Ok(out) => json!({ "ok": true, "site": re(r"Site:\s*(\S+)").captures(&plain(&out)).map(|c| c[1].to_string()) }),
        Err(e) => json!({ "ok": false, "error": e }),
    };
    json!({ "slack": slack.join().unwrap_or(json!({ "ok": false })), "jira": jira })
}

// --- Jira ---

#[tauri::command]
pub async fn jira_issue(key: String) -> Result<Value, String> {
    if !re(r"^[A-Z][A-Z0-9]+-\d+$").is_match(&key) {
        return Err("Bad issue key".into());
    }
    let site = cached(&JIRA_SITE, || acli(&["jira", "auth", "status"]).ok().map(|out| format!("https://{}", re(r"Site:\s*(\S+)").captures(&plain(&out)).map(|c| c[1].to_string()).unwrap_or_default())))
        .unwrap_or_default();
    let out = acli(&["jira", "workitem", "view", &key, "--json", "--fields", "summary,status,issuetype,priority,description"])?;
    let v: Value = serde_json::from_str(&out).map_err(|e| e.to_string())?;
    let f = &v["fields"];
    Ok(json!({
        "key": key, "url": format!("{site}/browse/{key}"), "summary": f["summary"], "status": f["status"]["name"],
        "statusCategory": f["status"]["statusCategory"]["key"], "type": f["issuetype"]["name"], "priority": f["priority"]["name"], "description": f["description"],
    }))
}

// A new ticket (a PR comment turned into one): a Task in the project, its key and link.
#[tauri::command]
pub async fn jira_create(project: String, summary: String, description: String) -> Result<Value, String> {
    let summary = summary.trim().to_string();
    if !re(r"^[A-Z][A-Z0-9]+$").is_match(&project) || summary.is_empty() || summary.len() > 250 || summary.contains('\n') || summary.starts_with('-') {
        return Err("Bad request".into());
    }
    let site = cached(&JIRA_SITE, || acli(&["jira", "auth", "status"]).ok().map(|out| format!("https://{}", re(r"Site:\s*(\S+)").captures(&plain(&out)).map(|c| c[1].to_string()).unwrap_or_default())))
        .unwrap_or_default();
    let desc = if description.trim().is_empty() { " ".to_string() } else { description };
    let out = acli(&["jira", "workitem", "create", "--project", &project, "--type", "Task", "--summary", &summary, "--description", &desc, "--json"])?;
    let v: Value = serde_json::from_str(&out).map_err(|e| e.to_string())?;
    let key = v["key"].as_str().ok_or("No key in Jira's answer")?.to_string();
    Ok(json!({ "key": key, "url": format!("{site}/browse/{key}") }))
}

// Tickets' priorities (the PR list's order), by key: one search for all of them.
#[tauri::command]
pub async fn jira_priorities(keys: Vec<String>) -> Result<Value, String> {
    let mut keys: Vec<String> = keys.into_iter().filter(|k| re(r"^[A-Z][A-Z0-9]+-\d+$").is_match(k)).collect();
    keys.sort();
    keys.dedup();
    keys.truncate(100);
    if keys.is_empty() {
        return Ok(json!({}));
    }
    let jql = format!("key in ({})", keys.join(","));
    let out = acli(&["jira", "workitem", "search", "--jql", &jql, "--fields", "priority", "--limit", "100", "--json"])?;
    let v: Value = serde_json::from_str(&out).map_err(|e| e.to_string())?;
    let mut m = serde_json::Map::new();
    for i in v.as_array().into_iter().flatten() {
        if let Some(k) = i["key"].as_str() {
            m.insert(k.to_string(), i["fields"]["priority"]["name"].as_str().unwrap_or("").into());
        }
    }
    Ok(Value::Object(m))
}

// --- CI job logs ---

/// The tail of a GitHub Actions job log: colours and timestamps dropped, ending at the last ##[error] (not the cleanup
/// after it), at most 60 lines.
pub fn log_tail(raw: &str) -> String {
    let plain = re(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)").replace_all(raw, "").replace('\r', "");
    let stamp = re(r"^\d{4}-\d\d-\d\dT[\d:.]+Z ?");
    let lines: Vec<String> = plain.trim_end().split('\n').map(|l| stamp.replace(l, "").into_owned()).collect();
    let end = lines.iter().rposition(|l| l.starts_with("##[error]")).map(|i| i + 1).unwrap_or(lines.len());
    lines[end.saturating_sub(60)..end].join("\n")
}

/// gh's token for one of the accounts it's signed in to (Settings → Accounts picks it); empty, its active one.
pub fn gh_token_of(user: &str) -> Result<String, String> {
    let mut args = vec!["auth", "token"];
    if !user.is_empty() {
        if !re(r"^[A-Za-z0-9-]{1,39}$").is_match(user) {
            return Err("Bad account".into());
        }
        args.extend(["--user", user]);
    }
    let o = run("gh", &args, None, SECONDS_30);
    if o.missing {
        return Err("The GitHub CLI isn't installed.".into());
    }
    if !o.ok {
        return Err(if user.is_empty() { "The GitHub CLI isn't signed in.".into() } else { format!("The GitHub CLI isn't signed in as {user}.") });
    }
    Ok(o.stdout.trim().to_string())
}

/// The accounts gh is signed in to on github.com, and which is its active one. (gh exits non-zero when any account
/// has a problem, but still prints them all.)
#[tauri::command]
pub async fn gh_accounts() -> Result<Value, String> {
    let o = run("gh", &["auth", "status", "--json", "hosts"], None, SECONDS_30);
    let v: Value = serde_json::from_str(&o.stdout).unwrap_or(Value::Null);
    let all = v["hosts"]["github.com"].as_array().cloned().unwrap_or_default();
    Ok(json!(all.iter().filter(|a| a["state"] == "success").map(|a| json!({ "login": a["login"], "active": a["active"] == json!(true) })).collect::<Vec<_>>()))
}

/// The hosts glab is signed in to, from its config file (glab-cli/config.yml): each with its user and where its API is.
/// Read directly, as `glab auth status` checks every token online (seconds); a bad token shows on the first request.
pub fn glab_hosts(text: &str) -> Vec<Value> {
    let host_ok = re(r"^[A-Za-z0-9.-]+(:\d+)?$");
    let (mut in_hosts, mut host_indent, mut out): (bool, Option<usize>, Vec<[String; 4]>) = (false, None, vec![]);
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if indent == 0 {
            in_hosts = t == "hosts:";
            continue;
        }
        if !in_hosts {
            continue;
        }
        let Some((k, v)) = t.split_once(':') else { continue };
        let unq = |x: &str| x.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
        let (k, v) = (unq(k), unq(v));
        if *host_indent.get_or_insert(indent) == indent {
            out.push([k, String::new(), String::new(), String::new()]); // host, user, api_host, api_protocol
        } else if let Some(cur) = out.last_mut() {
            match k.as_str() { "user" => cur[1] = v, "api_host" => cur[2] = v, "api_protocol" => cur[3] = v, _ => {} }
        }
    }
    out.into_iter()
        .filter(|[h, u, _, _]| !u.is_empty() && host_ok.is_match(h))
        .map(|[h, u, api, proto]| {
            let api = if api.is_empty() { h.clone() } else { api };
            let proto = if proto.is_empty() { "https".to_string() } else { proto };
            json!({ "host": h, "login": u, "api": format!("{proto}://{api}") })
        })
        .collect()
}

#[tauri::command]
pub async fn glab_accounts() -> Result<Value, String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let dirs = [
        std::env::var("GLAB_CONFIG_DIR").ok(),
        std::env::var("XDG_CONFIG_HOME").ok().map(|x| format!("{x}/glab-cli")),
        Some(format!("{home}/Library/Application Support/glab-cli")),
        Some(format!("{home}/.config/glab-cli")),
    ];
    for d in dirs.into_iter().flatten() {
        if let Ok(text) = std::fs::read_to_string(format!("{d}/config.yml")) {
            return Ok(json!(glab_hosts(&text)));
        }
    }
    Ok(json!([]))
}

/// glab's token for a host, read on every call so `glab auth login` applies on reload. `refresh`: first a request
/// through glab, which renews an expired OAuth token (glab renews only when it makes a request itself).
#[tauri::command]
pub async fn glab_token(host: String, refresh: Option<bool>) -> Result<String, String> {
    if !re(r"^[A-Za-z0-9.-]+(:\d+)?$").is_match(&host) {
        return Err("Bad host".into());
    }
    if refresh.unwrap_or(false) {
        let _ = run("glab", &["api", "user", "--hostname", &host], None, SECONDS_30);
    }
    let o = run("glab", &["config", "get", "token", "--host", &host], None, SECONDS_30);
    if o.missing {
        return Err("The GitLab CLI (glab) isn't installed.".into());
    }
    let token = o.stdout.trim();
    if !o.ok || token.is_empty() {
        return Err(format!("glab isn't signed in to {host}. Run `glab auth login --hostname {host}`, then reload."));
    }
    Ok(token.to_string())
}

#[tauri::command]
pub async fn job_log(repo: String, job: u64, user: Option<String>) -> Result<String, String> {
    if !re(r"^[\w.-]+/[\w.-]+$").is_match(&repo) {
        return Err("Bad job".into());
    }
    let path = format!("repos/{repo}/actions/jobs/{job}/logs");
    // gh api as the account lgtm uses.
    let token = match user.as_deref().filter(|u| !u.is_empty()) {
        Some(u) => Some(gh_token_of(u)?),
        None => None,
    };
    let env: Vec<(&str, &str)> = token.as_deref().map(|t| ("GH_TOKEN", t)).into_iter().collect();
    // Newer gh refuses to print escape sequences without --allow-escape-sequences; older gh doesn't know the flag.
    let mut o = run_env("gh", &["api", "--allow-escape-sequences", &path], None, SECONDS_30, &env);
    if !o.ok && o.stderr.contains("unknown flag") {
        o = run_env("gh", &["api", &path], None, SECONDS_30, &env);
    }
    if !o.ok {
        return Err(last_line(&o.stderr));
    }
    Ok(log_tail(&o.stdout))
}

// --- Slack: status, threads, messages ---

/// A message's own links: its text, and the URLs its previews unfurl (not their text: a stacked PR's preview lists the
/// other layers).
fn own_links(m: &Value) -> String {
    let mut text = m["text"].as_str().unwrap_or("").to_string();
    for a in m["attachments"].as_array().into_iter().flatten() {
        for k in ["from_url", "original_url", "app_unfurl_url", "title_link"] {
            text += &format!(" {}", a[k].as_str().unwrap_or(""));
        }
    }
    text
}

/// DMs you've already had about this PR (its link in a direct message, newest first): each becomes your thread with that
/// person for it, when Slack people knows who they are on GitHub, so lgtm's messages to them reply there. Searched once
/// a run per PR; saved with the threads lgtm starts itself. The server's dmThreads().
fn dm_threads(pr: &str) -> Vec<(String, Value)> {
    let searched = DM_SEARCH.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(v) = searched.lock().unwrap().get(pr) {
        return v.clone();
    }
    let (repo, n) = pr.split_once('#').unwrap_or((pr, ""));
    let page = pr_page(repo, n);
    let link = re(&format!(r"{}(\D|$)", regex::escape(&page)));
    let r = slackcli(&["search", "messages", &page, "--json", "--limit", "40"], None);
    let users = config::read("config.json", true).map(|c| c["slackUsers"].clone()).unwrap_or(Value::Null);
    let login_of = |id: &str| users.as_object().and_then(|m| m.iter().find(|(_, v)| v.as_str() == Some(id)).map(|(l, _)| l.clone()));
    let threads = config::read("slack-threads.json", false).unwrap_or(json!({}));
    let mut found: Vec<(String, Value)> = vec![];
    let matches = if r.ok { parse_json(&r.stdout).and_then(|v| v["matches"].as_array().cloned()).unwrap_or_default() } else { vec![] };
    for m in &matches {
        if m["channel"]["is_im"] != json!(true) || !link.is_match(&own_links(m)) {
            continue;
        }
        let Some(other) = m["channel"]["name"].as_str() else { continue }; // a DM's name is the other person's user ID
        let Some(login) = login_of(other) else { continue };
        let key = format!("{pr}:{login}");
        if !threads[&key].is_null() || found.iter().any(|(k, _)| *k == key) {
            continue;
        }
        let root = m["permalink"].as_str().and_then(|p| re(r"thread_ts=([\d.]+)").captures(p).map(|c| c[1].to_string()));
        let ts = root.or_else(|| m["ts"].as_str().map(String::from)).unwrap_or_default();
        found.push((key, json!({ "channel": m["channel"]["id"], "ts": ts, "user": other })));
    }
    if !found.is_empty() && !dry_run() {
        let mut all = threads.clone();
        for (k, v) in &found {
            all[k] = v.clone();
        }
        let _ = config::write("slack-threads.json", &all);
    }
    searched.lock().unwrap().insert(pr.to_string(), found.clone());
    found
}
static DM_SEARCH: OnceLock<Mutex<HashMap<String, Vec<(String, Value)>>>> = OnceLock::new();

/// A ticket moved to another status (after its PR merges: the merge box), by the status's name as Jira shows it.
#[tauri::command]
pub async fn jira_move(key: String, status: String) -> Result<(), String> {
    let status = status.trim().to_string();
    if !re(r"^[A-Z][A-Z0-9]+-\d+$").is_match(&key) || status.is_empty() || status.chars().count() > 60 || status.contains(['\n', '\r']) || status.starts_with('-') {
        return Err("Bad request".into());
    }
    acli(&["jira", "workitem", "transition", "--key", &key, "--status", &status, "--yes"]).map(|_| ())
}

/// A project's statuses (Jira's names, and their category: new, indeterminate or done), for the after-merge pickers.
/// acli can't list them, so: a ticket in none of the ones found so far, again and again (each query finds one more),
/// the three categories side by side.
#[tauri::command]
pub async fn jira_statuses(project: String) -> Result<Vec<Value>, String> {
    if !re(r"^[A-Z][A-Z0-9]+$").is_match(&project) {
        return Err("Bad project".into());
    }
    let in_category = |cat: &str, key: &str| -> Result<Vec<Value>, String> {
        let mut found: Vec<String> = Vec::new();
        for _ in 0..25 {
            let not = if found.is_empty() { String::new() } else { format!(" AND status not in ({})", found.iter().map(|s| Value::from(s.as_str()).to_string()).collect::<Vec<_>>().join(", ")) };
            let jql = format!("project = {project} AND statusCategory = \"{cat}\"{not}");
            let out = acli(&["jira", "workitem", "search", "--jql", &jql, "--fields", "status", "--limit", "1", "--json"])?;
            match serde_json::from_str::<Value>(&out).ok().and_then(|v| v[0]["fields"]["status"]["name"].as_str().map(String::from)) {
                Some(name) => found.push(name),
                None => break,
            }
        }
        Ok(found.into_iter().map(|name| json!({ "name": name, "category": key })).collect())
    };
    std::thread::scope(|s| {
        let parts: Vec<_> = [("To Do", "new"), ("In Progress", "indeterminate"), ("Done", "done")].iter().map(|(c, k)| s.spawn(move || in_category(c, k))).collect();
        let mut all = Vec::new();
        for p in parts {
            all.extend(p.join().map_err(|_| "Couldn't list the statuses".to_string())??);
        }
        Ok(all)
    })
}

/// Links to this PR's Slack threads (one per person messaged), as permalinks on the workspace's own URL.
fn pr_threads(pr: &str) -> Vec<Value> {
    if !re(PR_REF).is_match(pr) {
        return vec![];
    }
    let mut threads = config::read("slack-threads.json", false).unwrap_or(json!({}));
    for (k, v) in dm_threads(pr) {
        if threads[&k].is_null() {
            threads[&k] = v;
        }
    }
    let prefix = format!("{pr}:");
    let mine: Vec<(String, Value)> = threads.as_object().map(|m| m.iter().filter(|(k, _)| k.starts_with(&prefix)).map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
    if mine.is_empty() {
        return vec![];
    }
    let Some(base) = cached(&SLACK_URL, || {
        let r = slackcli(&["team", "info", "--json"], None);
        if r.ok { parse_json(&r.stdout).and_then(|v| v["url"].as_str().map(String::from)) } else { None }
    }) else {
        return vec![];
    };
    let users = config::read("config.json", true).map(|c| c["slackUsers"].clone()).unwrap_or(Value::Null);
    mine.into_iter()
        .filter_map(|(k, t)| {
            let (channel, ts) = (t["channel"].as_str()?, t["ts"].as_str()?);
            let login = &k[prefix.len()..];
            // Who it's with: as saved with the thread, else the Slack people mapping (threads from before it was saved).
            // "#qa": the QA request, in a channel: its name, no one's picture.
            let who = if login.starts_with('#') { Value::Null } else { t["user"].as_str().or(users[login].as_str()).and_then(slack_profile).unwrap_or(Value::Null) };
            let name = if who["name"].is_null() { t["name"].clone() } else { who["name"].clone() };
            // last: a message lgtm can take back (slack_delete)
            Some(json!({ "login": login, "url": format!("{base}archives/{channel}/p{}", ts.replace('.', "")), "name": name, "image": who["image"], "last": !t["last"].is_null() }))
        })
        .collect()
}

#[tauri::command]
pub async fn slack_status(pr: Option<String>) -> Value {
    let r = slackcli(&["auth", "whoami"], None);
    let threads = pr.map(|p| pr_threads(&p)).unwrap_or_default();
    json!({ "configured": r.ok, "error": if r.ok { Value::Null } else { r.error.into() }, "threads": threads })
}

/// The message's GitHub mentions as Slack ones: <@gh:login> (and <@gh:*>, the one it's for) becomes <@U…> for whoever
/// that is on Slack (the Slack people mapping, or for the recipient their email), else stays @login.
fn mentions(text: &str, r: &Recipient, users: &Value) -> String {
    if !text.contains("<@gh:") {
        return text.to_string();
    }
    re(MENTION)
        .replace_all(text, |c: &regex::Captures| {
            let login = if &c[1] == "*" { r.login.as_str() } else { &c[1] };
            let who = users[login].as_str().map(String::from).or_else(|| if login == r.login { r.emails.first().cloned() } else { None });
            let id = who.and_then(|w| if re(r"^U[A-Z0-9]+$").is_match(&w) { Some(w) } else { slack_profile(&w)?["id"].as_str().map(String::from) });
            id.map_or(format!("@{login}"), |id| format!("<@{id}>"))
        })
        .into_owned()
}

/// Your review guide (Settings → Coding agents) as review-guide.md in lgtm's config folder, which the lgtm-review skills
/// tell Claude Code and Codex to follow when they review; empty text (the guide off or empty) removes it.
#[tauri::command]
pub async fn review_guide_file(text: String) -> Result<(), String> {
    if text.len() > 200_000 {
        return Err("Too long".into());
    }
    let d = config::dir();
    let path = d.join("review-guide.md");
    if text.trim().is_empty() {
        return match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    }
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    let tmp = d.join("review-guide.md.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// The PRs' Slack threads (slack-threads.json), for Settings → Backup: all of them, or a backup's merged in (its
/// entries replace ones with the same key).
#[tauri::command]
pub async fn slack_threads(merge: Option<HashMap<String, Value>>) -> Result<Value, String> {
    let mut threads = config::read("slack-threads.json", false).unwrap_or(json!({}));
    let Some(incoming) = merge else { return Ok(threads) };
    let (key, ch, ts) = (re(r"^[\w.:-]+(/[\w.-]+)+#\d+:(#qa|[\w-]{1,39}|[A-Za-z0-9_.-]{1,255}@[A-Za-z0-9.:-]{1,253})$"), re(r"^[CDG][A-Z0-9]+$"), re(r"^\d+\.\d+$"));
    let text = |v: &Value| v.is_null() || v.as_str().is_some_and(|s| s.chars().count() <= 200);
    if incoming.len() > 5000 || !incoming.iter().all(|(k, v)| key.is_match(k) && v["channel"].as_str().is_some_and(|c| ch.is_match(c)) && v["ts"].as_str().is_some_and(|t| ts.is_match(t)) && text(&v["user"]) && text(&v["name"])) {
        return Err("Bad request".into());
    }
    if !threads.is_object() {
        threads = json!({});
    }
    for (k, v) in incoming {
        let mut t = json!({ "channel": v["channel"], "ts": v["ts"] });
        for f in ["user", "name"] {
            if v[f].is_string() {
                t[f] = v[f].clone();
            }
        }
        threads[&k] = t;
    }
    config::write("slack-threads.json", &threads)?;
    Ok(threads)
}

/// A #name as its channel (Slack's channel search, exact name): slackcli's own lookup by name pages through every
/// channel, slower than its time limit. An ID or link as it is. Ok((id, name when known)).
fn channel_id(channel: &str) -> Result<(String, Option<String>), String> {
    let Some(name) = channel.strip_prefix('#') else { return Ok((channel.to_string(), None)) };
    let r = slackcli(&["search", "channels", name, "--json", "--limit", "20"], None);
    if !r.ok {
        return Err(r.error);
    }
    let all = parse_json(&r.stdout).and_then(|v| v["channels"].as_array().cloned()).unwrap_or_default();
    let named = |c: &Value| c["name"].as_str().unwrap_or("").to_string();
    if let Some(id) = all.iter().find(|c| named(c) == name).and_then(|c| c["id"].as_str().map(String::from)) {
        return Ok((id, Some(channel.to_string())));
    }
    // Not that name: the one it most likely meant (one starting with it, else one containing it), to offer.
    let near = all.iter().map(named).find(|n| n.starts_with(name)).or_else(|| all.iter().map(named).find(|n| n.contains(name)));
    Err(match near {
        Some(n) => format!("no channel named {channel} (did you mean #{n}?)"),
        None => format!("no channel named {channel}"),
    })
}

/// ✅ on the posts outside DMs where the PR's author linked it (their review request), once it's approved or merged
/// (Settings → Slack). author: a GitHub login matched on Slack; none: you. Not your QA request. Searched fresh each
/// time; back: where they were. The server's markDone().
#[tauri::command]
pub async fn slack_done(pr: String, author: Option<String>) -> Result<Value, String> {
    let mut done: Vec<String> = vec![];
    for m in request_posts(&pr, &author)? {
        let ch = format!("--channel-id={}", m["channel"]["id"].as_str().unwrap_or(""));
        let ts = format!("--timestamp={}", m["ts"].as_str().unwrap_or(""));
        let mut args = vec!["messages", "react", ch.as_str(), ts.as_str(), "--emoji", "white_check_mark", "--json"];
        if dry_run() {
            args.push("--dry-run");
        }
        let x = slackcli(&args, None);
        let at = posted_in(&m);
        if (x.ok || x.error.contains("already_reacted")) && !done.contains(&at) {
            done.push(at);
        }
    }
    Ok(json!({ "done": done }))
}

fn posted_in(m: &Value) -> String {
    if m["channel"]["is_mpim"] == json!(true) { "a group message".to_string() } else { format!("#{}", m["channel"]["name"].as_str().unwrap_or("")) }
}

/// The GitHub app's posts for a PR in its channels (the thread it starts: "Pull request opened by…"), found once a run
/// per PR: the PR's link searched among the GitHub app's posts, then only the threads whose first post is that PR's
/// (another PR's post can link it too). The server's githubAppThreads().
static APP_THREADS: OnceLock<Mutex<HashMap<String, Vec<(String, String)>>>> = OnceLock::new();
fn github_app_threads(pr: &str) -> Vec<(String, String)> {
    if let Some(t) = APP_THREADS.get_or_init(Default::default).lock().unwrap().get(pr) {
        return t.clone();
    }
    let (repo, n) = pr.split_once('#').unwrap_or((pr, ""));
    let page = pr_page(repo, n);
    let own = re(&format!(r"{}(\D|$)", regex::escape(&page)));
    let quoted = format!("\"{page}\"");
    let r = slackcli(&["search", "messages", quoted.as_str(), "--json", "--limit", "40"], None);
    let matches = if r.ok { parse_json(&r.stdout).and_then(|v| v["matches"].as_array().cloned()).unwrap_or_default() } else { vec![] };
    let mut roots: Vec<(String, String)> = vec![];
    for m in matches {
        if m["username"].as_str() != Some("github") || m["channel"]["is_im"] == json!(true) {
            continue;
        }
        let Some(ch) = m["channel"]["id"].as_str() else { continue };
        let ts = m["permalink"].as_str().and_then(|p| re(r"thread_ts=(\d+\.\d+)").captures(p).map(|c| c[1].to_string())).or_else(|| m["ts"].as_str().map(String::from)).unwrap_or_default();
        if !ts.is_empty() && !roots.iter().any(|(c, t)| c == ch && *t == ts) {
            roots.push((ch.to_string(), ts));
        }
    }
    let out: Vec<(String, String)> = roots
        .into_iter()
        .filter(|(ch, ts)| {
            let x = slackcli(&["conversations", "read", ch, "--thread-ts", ts, "--limit", "1", "--json"], None);
            let first = parse_json(&x.stdout).and_then(|v| v["messages"].get(0).cloned()).unwrap_or(Value::Null);
            first["ts"].as_str() == Some(ts.as_str())
                && first["attachments"].as_array().into_iter().flatten().any(|a| own.is_match(a["title"].as_str().unwrap_or("")) && a["pretext"].as_str().unwrap_or("").starts_with("Pull request "))
        })
        .collect();
    if !out.is_empty() {
        APP_THREADS.get_or_init(Default::default).lock().unwrap().insert(pr.to_string(), out.clone());
    }
    out
}

/// 👀 on them when you open the PR to review it, ✅ once you approve, 📝 once you ask for changes (the others taken
/// off): Settings → Slack. Back: the channels they're in. The server's markSeen().
#[tauri::command]
pub async fn slack_seen(pr: String, mark: String) -> Result<Value, String> {
    const EMOJI: [(&str, &str); 3] = [("eyes", "eyes"), ("approved", "white_check_mark"), ("changes", "memo")];
    let Some(&(_, emoji)) = EMOJI.iter().find(|(k, _)| *k == mark) else { return Err("Bad Slack request".into()) };
    if !re(PR_REF).is_match(&pr) || pr.split('/').next().is_some_and(|h| h.contains('.')) {
        return Err("Bad Slack request".into());
    }
    let mut channels: Vec<String> = vec![];
    for (ch, ts) in github_app_threads(&pr) {
        let c = format!("--channel-id={ch}");
        let t = format!("--timestamp={ts}");
        for (k, e) in EMOJI {
            if k != mark {
                let mut args = vec!["messages", "unreact", c.as_str(), t.as_str(), "--emoji", e, "--json"];
                if dry_run() {
                    args.push("--dry-run");
                }
                slackcli(&args, None);
            }
        }
        let mut args = vec!["messages", "react", c.as_str(), t.as_str(), "--emoji", emoji, "--json"];
        if dry_run() {
            args.push("--dry-run");
        }
        let x = slackcli(&args, None);
        if (x.ok || x.error.contains("already_reacted")) && !channels.contains(&ch) {
            channels.push(ch);
        }
    }
    Ok(json!({ "channels": channels }))
}

/// These channels read up to their latest message: nothing waits for your review. The server's markRead().
#[tauri::command]
pub async fn slack_mark_read(channels: Vec<String>) -> Result<Value, String> {
    if channels.len() > 50 || !channels.iter().all(|c| re(r"^[CG][A-Z0-9]+$").is_match(c)) {
        return Err("Bad Slack request".into());
    }
    let mut read: Vec<String> = vec![];
    for c in channels {
        let x = slackcli(&["conversations", "read", c.as_str(), "--limit", "1", "--json"], None);
        let Some(last) = parse_json(&x.stdout).and_then(|v| v["messages"][0]["ts"].as_str().map(String::from)) else { continue };
        let mut args = vec!["conversations", "mark-read", c.as_str(), "--ts", last.as_str(), "--yes", "--json"];
        if dry_run() {
            args.push("--dry-run");
        }
        if slackcli(&args, None).ok {
            read.push(c);
        }
    }
    Ok(json!({ "read": read }))
}

/// The PR's review request (the latest of those slack_done finds): where it is, or with text, a reply in its thread.
/// The server's requestReply().
#[tauri::command]
pub async fn slack_request(pr: String, author: Option<String>, text: Option<String>, replies: Option<bool>) -> Result<Value, String> {
    if text.as_ref().is_some_and(|t| t.trim().is_empty() || t.chars().count() > 4000) {
        return Err("Bad Slack request".into());
    }
    let Some(m) = request_posts(&pr, &author)?.into_iter().next() else { return Ok(json!({ "where": null })) };
    // The thread it's in: its own, or, when the request is itself a reply, that one.
    let own_ts = m["ts"].as_str().unwrap_or("").to_string();
    let root = m["thread_ts"].as_str().map(String::from)
        .or_else(|| m["permalink"].as_str().and_then(|p| re(r"thread_ts=(\d+\.\d+)").captures(p).map(|c| c[1].to_string())))
        .unwrap_or_else(|| own_ts.clone());
    if let Some(t) = &text {
        let ch = format!("--recipient-id={}", m["channel"]["id"].as_str().unwrap_or(""));
        let ts = format!("--thread-ts={root}");
        let mut args = vec!["messages", "send", ch.as_str(), ts.as_str(), "--message-file", "-", "--json"];
        if dry_run() {
            args.push("--dry-run");
        }
        let users = config::read("config.json", true)?["slackUsers"].clone();
        let body = mentions(t, &Recipient { login: String::new(), emails: vec![], at: None }, &users); // <@gh:login> tags them
        let r = slackcli(&args, Some(&body));
        if !r.ok {
            return Err(r.error);
        }
    }
    if replies != Some(true) {
        return Ok(json!({ "where": posted_in(&m) }));
    }
    let ch = m["channel"]["id"].as_str().unwrap_or("");
    let r = slackcli(&["conversations", "read", ch, "--thread-ts", &root, "--json", "--limit", "200"], None);
    let said = if r.ok { parse_json(&r.stdout).and_then(|v| v["messages"].as_array().cloned()).unwrap_or_default() } else { vec![] };
    let at = |v: &Value| v.as_str().and_then(|t| t.parse::<f64>().ok()).unwrap_or(0.0);
    let mine = at(&m["ts"]);
    let others: Vec<&Value> = said.iter().filter(|x| at(&x["ts"]) > mine && x["user"] != m["user"]).map(|x| &x["ts"]).collect();
    Ok(json!({ "where": posted_in(&m), "url": m["permalink"], "replies": others }))
}

/// GitHub PRs someone asked you about on Slack in the last 7 days: a PR link in a DM to you, or beside a tag of you, from
/// someone else. One per PR, newest first. The server's slackAsked().
#[tauri::command]
pub async fn slack_asked(lab: Option<bool>) -> Value {
    let lab = lab == Some(true);
    let Some(me) = cached(&SLACK_ME, || {
        let r = slackcli(&["auth", "whoami", "--json"], None);
        parse_json(&r.stdout).and_then(|v| v["user_id"].as_str().map(String::from))
    })
    .filter(|m| re(r"^U[A-Z0-9]+$").is_match(m)) else { return json!([]) };
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0) - 7.0 * 86_400.0;
    let users = config::read("config.json", true).map(|c| c["slackUsers"].clone()).unwrap_or(Value::Null);
    let login_of = |id: &str| users.as_object().and_then(|o| o.iter().find(|(_, v)| v.as_str() == Some(id)).map(|(l, _)| l.clone()));
    let link = if lab { re(r"https://([\w.-]+)/([\w./-]+?)/-/merge_requests/(\d+)(\D|$)") } else { re(r"https://github\.com/([\w.-]+)/([\w.-]+)/pull/(\d+)(\D|$)") };
    let tag = format!("<@{me}>");
    let words = if lab { "merge_requests" } else { "github.com pull" };
    let mut out: Vec<Value> = vec![];
    for (q, dm) in [(format!("{words} to:me"), true), (format!("{words} {tag}"), false)] {
        let r = slackcli(&["search", "messages", &q, "--json", "--limit", "50"], None);
        let matches = if r.ok { parse_json(&r.stdout).and_then(|v| v["matches"].as_array().cloned()).unwrap_or_default() } else { vec![] };
        for m in &matches {
            let Some(user) = m["user"].as_str().filter(|u| *u != me) else { continue };
            if if dm { m["channel"]["is_im"] != json!(true) } else { !m["text"].as_str().unwrap_or("").contains(&tag) } {
                continue;
            }
            let ts = m["ts"].as_str().unwrap_or("").to_string();
            if ts.parse::<f64>().unwrap_or(0.0) < since {
                continue;
            }
            let thread = m["thread_ts"].as_str().map(String::from)
                .or_else(|| m["permalink"].as_str().and_then(|p| re(r"thread_ts=(\d+\.\d+)").captures(p).map(|c| c[1].to_string())))
                .unwrap_or_else(|| ts.clone());
            for c in link.captures_iter(&own_links(m)) {
                let pr = format!("{}/{}#{}", &c[1], &c[2], &c[3]);
                let ask = json!({ "pr": pr, "user": user, "url": m["permalink"], "ts": ts, "channel": m["channel"]["id"], "thread": thread });
                match out.iter_mut().find(|a| a["pr"] == json!(pr)) {
                    Some(a) if a["ts"].as_str().unwrap_or("") >= ts.as_str() => {}
                    Some(a) => *a = ask,
                    None => out.push(ask),
                }
            }
        }
    }
    out.sort_by(|a, b| b["ts"].as_str().cmp(&a["ts"].as_str()));
    out.truncate(20);
    for a in out.iter_mut() {
        let user = a["user"].as_str().unwrap_or("").to_string();
        let login = login_of(&user);
        a["name"] = if login.is_some() { Value::Null } else { slack_profile(&user).map(|p| p["name"].clone()).unwrap_or(Value::Null) };
        a["login"] = json!(login);
    }
    json!(out)
}

/// Who I sent this PR's link to in a DM (Settings → Slack, slackSent): their GitHub logins, newest first, with the
/// message. The server's slackSentTo().
#[tauri::command]
pub async fn slack_sent(pr: String) -> Result<Value, String> {
    if !re(PR_REF).is_match(&pr) {
        return Err("Bad Slack request".into());
    }
    let Some(me) = cached(&SLACK_ME, || {
        let r = slackcli(&["auth", "whoami", "--json"], None);
        parse_json(&r.stdout).and_then(|v| v["user_id"].as_str().map(String::from))
    })
    .filter(|m| re(r"^U[A-Z0-9]+$").is_match(m)) else { return Ok(json!([])) };
    let (repo, n) = pr.split_once('#').unwrap_or((&pr, ""));
    let page = pr_page(repo, n);
    let link = re(&format!(r"{}(\D|$)", regex::escape(&page)));
    let users = config::read("config.json", true).map(|c| c["slackUsers"].clone()).unwrap_or(Value::Null);
    let r = slackcli(&["search", "messages", &page, "--json", "--limit", "40"], None);
    let matches = if r.ok { parse_json(&r.stdout).and_then(|v| v["matches"].as_array().cloned()).unwrap_or_default() } else { vec![] };
    let mut out: Vec<Value> = vec![];
    for m in &matches {
        if m["channel"]["is_im"] != json!(true) || m["user"].as_str() != Some(me.as_str()) || !link.is_match(&own_links(m)) {
            continue;
        }
        let them = m["channel"]["name"].as_str().unwrap_or(""); // a DM's name is the other person's user ID
        let login = users.as_object().and_then(|o| o.iter().find(|(_, v)| v.as_str() == Some(them)).map(|(l, _)| l.clone()));
        if let Some(l) = login.filter(|l| !out.iter().any(|o| o["login"] == json!(l))) {
            out.push(json!({ "login": l, "url": m["permalink"] }));
        }
    }
    Ok(json!(out))
}

/// A reply in a thread (where you were asked: Settings → Slack). The server's slackReply().
#[tauri::command]
pub async fn slack_reply(channel: String, thread: String, text: String) -> Result<Value, String> {
    if !re(r"^[CDG][A-Z0-9]+$").is_match(&channel) || !re(r"^\d+\.\d+$").is_match(&thread) || text.trim().is_empty() || text.chars().count() > 4000 {
        return Err("Bad Slack request".into());
    }
    let users = config::read("config.json", true)?["slackUsers"].clone();
    let body = mentions(&text, &Recipient { login: String::new(), emails: vec![], at: None }, &users);
    let (ch, ts) = (format!("--recipient-id={channel}"), format!("--thread-ts={thread}"));
    let mut args = vec!["messages", "send", ch.as_str(), ts.as_str(), "--message-file", "-", "--json"];
    if dry_run() {
        args.push("--dry-run");
    }
    let r = slackcli(&args, Some(&body));
    if !r.ok {
        return Err(r.error);
    }
    Ok(json!({ "ok": true }))
}

fn request_posts(pr: &str, author: &Option<String>) -> Result<Vec<Value>, String> {
    if !re(PR_REF).is_match(pr) || author.as_ref().is_some_and(|a| a.len() > 100) {
        return Err("Bad Slack request".into());
    }
    let by = match &author {
        Some(a) => config::read("config.json", true).ok().and_then(|c| c["slackUsers"][a.as_str()].as_str().map(String::from)),
        None => cached(&SLACK_ME, || {
            let r = slackcli(&["auth", "whoami", "--json"], None);
            parse_json(&r.stdout).and_then(|v| v["user_id"].as_str().map(String::from))
        }),
    };
    let Some(by) = by.filter(|b| re(r"^U[A-Z0-9]+$").is_match(b)) else { return Ok(vec![]) };
    let (repo, n) = pr.split_once('#').unwrap_or((pr, ""));
    let page = pr_page(repo, n);
    let link = re(&format!(r"{}(\D|$)", regex::escape(&page)));
    let qa = config::read("slack-threads.json", false).ok().and_then(|t| t[&format!("{pr}:#qa")]["ts"].as_str().map(String::from));
    let r = slackcli(&["search", "messages", &page, "--json", "--limit", "40"], None);
    let matches = if r.ok { parse_json(&r.stdout).and_then(|v| v["matches"].as_array().cloned()).unwrap_or_default() } else { vec![] };
    Ok(matches.into_iter().filter(|m| m["channel"].is_object() && m["channel"]["is_im"] != json!(true) && m["user"].as_str() == Some(&by) && m["ts"].as_str() != qa.as_deref() && link.is_match(&own_links(m))).take(3).collect())
}

/// A message in a channel (the QA request, Settings → Slack): its ID, #name or link. Back: its permalink.
#[tauri::command]
pub async fn slack_post(channel: String, text: String, pr: String, kind: Option<String>) -> Result<Value, String> {
    if !re(r"^([CG][A-Z0-9]+|#[\w.-]+|https://[\w-]+\.slack\.com/archives/[CG][A-Z0-9]+/?)$").is_match(&channel) || text.trim().is_empty() || text.chars().count() > 4000 || !re(PR_REF).is_match(&pr) {
        return Err("Bad Slack request".into());
    }
    let (id, name) = channel_id(&channel)?;
    let users = config::read("config.json", true)?["slackUsers"].clone();
    let body = mentions(&text, &Recipient { login: String::new(), emails: vec![], at: None }, &users);
    let recipient = format!("--recipient-id={id}");
    let mut args = vec!["messages", "send", recipient.as_str(), "--message-file", "-", "--json"];
    if dry_run() {
        args.push("--dry-run");
    }
    let r = slackcli(&args, Some(&body));
    if !r.ok {
        return Err(r.error);
    }
    if dry_run() {
        return Ok(json!({ "url": null, "dryRun": r.stdout.trim() }));
    }
    let sent = parse_json(&r.stdout).unwrap_or(Value::Null);
    // Kept with the PR's DM threads (slack-threads.json, as "<pr>:#qa": no GitHub login has a #), shown beside its title.
    if let (Some(ch), Some(ts), false) = (sent["channel_id"].as_str(), sent["ts"].as_str(), kind.as_deref() == Some("review")) {
        let mut threads = config::read("slack-threads.json", false).unwrap_or(json!({}));
        threads[&format!("{pr}:#qa")] = json!({ "channel": ch, "ts": ts, "name": name.unwrap_or(channel.clone()) });
        config::write("slack-threads.json", &threads)?;
    }
    let base = cached(&SLACK_URL, || {
        let r = slackcli(&["team", "info", "--json"], None);
        if r.ok { parse_json(&r.stdout).and_then(|v| v["url"].as_str().map(String::from)) } else { None }
    });
    let url = match (base, sent["channel_id"].as_str(), sent["ts"].as_str()) {
        (Some(b), Some(ch), Some(ts)) => json!(format!("{b}archives/{ch}/p{}", ts.replace('.', ""))),
        _ => Value::Null,
    };
    Ok(json!({ "url": url }))
}

/// The QA requests' replies, per PR asked ("owner/repo#n", ones with a request): the times of replies from others, and
/// the latest that signs it off ("signed off", "sign-off", "signoff"…) or raises an issue ("bug", "error", "crash"),
/// which says so; a reply's forwarded message counts as its text. Read from Slack each time.
#[tauri::command]
pub async fn slack_qa(prs: Vec<String>) -> Value {
    let threads = config::read("slack-threads.json", false).unwrap_or(json!({}));
    let me = cached(&SLACK_ME, || {
        let r = slackcli(&["auth", "whoami", "--json"], None);
        parse_json(&r.stdout).and_then(|v| v["user_id"].as_str().map(String::from))
    });
    let (signed, issue) = (re(r"(?i)\bsign(?:ed)?[\s-]?off\b"), re(r"(?i)\b(bugs?|errors?|crash(?:es|ed|ing)?)\b"));
    let mut out = json!({});
    for pr in prs.iter().take(100).filter(|p| re(PR_REF).is_match(p)) {
        let t = &threads[&format!("{pr}:#qa")];
        let (Some(ch), Some(ts)) = (t["channel"].as_str(), t["ts"].as_str()) else { continue };
        if !re(r"^[CG][A-Z0-9]+$").is_match(ch) || !re(r"^\d+\.\d+$").is_match(ts) {
            continue;
        }
        let r = slackcli(&["conversations", "read", ch, "--thread-ts", ts, "--json", "--limit", "200"], None);
        if !r.ok {
            continue;
        }
        let msgs = parse_json(&r.stdout).and_then(|v| v["messages"].as_array().cloned()).unwrap_or_default();
        let replies: Vec<&Value> = msgs.iter().filter(|m| m["ts"].as_str() != Some(ts) && m["user"].as_str() != me.as_deref()).collect();
        let said = |m: &Value| {
            let mut s = m["text"].as_str().unwrap_or("").to_string();
            for a in m["attachments"].as_array().into_iter().flatten() {
                s.push('\n');
                s.push_str(a["fallback"].as_str().or(a["text"].as_str()).unwrap_or(""));
            }
            s
        };
        let last = replies.iter().rev().map(|m| said(m)).find(|s| signed.is_match(s) || issue.is_match(s));
        let status = last.map(|s| if signed.is_match(&s) { "signed" } else { "issue" });
        out[pr.as_str()] = json!({ "replies": replies.iter().map(|m| m["ts"].clone()).collect::<Vec<_>>(), "status": status });
    }
    out
}

/// Does the channel exist (Settings → Slack → QA channel)? A dry run of a message names it; an ID it can't name is read
/// (one message) to tell. Nothing is sent.
#[tauri::command]
pub async fn slack_channel(channel: String) -> Value {
    if !re(r"^([CG][A-Z0-9]+|#[\w.-]+|https://[\w-]+\.slack\.com/archives/[CG][A-Z0-9]+/?)$").is_match(&channel) {
        return json!({ "ok": false, "error": "not a channel ID, #name or link" });
    }
    let channel = match channel_id(&channel) {
        Ok((id, Some(name))) => return json!({ "ok": true, "name": name, "id": id }),
        Ok((id, None)) => id,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let recipient = format!("--recipient-id={channel}");
    let r = slackcli(&["messages", "send", recipient.as_str(), "--message-file", "-", "--json", "--dry-run"], Some("."));
    if !r.ok {
        return json!({ "ok": false, "error": r.error });
    }
    let target = parse_json(&r.stdout).map(|v| v["target"].clone()).unwrap_or(Value::Null);
    if let Some(name) = target["name"].as_str() {
        return json!({ "ok": true, "name": name, "id": target["id"] });
    }
    let id = target["id"].as_str().unwrap_or(&channel).to_string();
    let read = slackcli(&["conversations", "read", &id, "--limit", "1", "--json", "--fields", "ts"], None);
    if read.ok { json!({ "ok": true, "id": id }) } else { json!({ "ok": false, "error": read.error }) }
}

#[derive(Deserialize)]
pub struct Recipient {
    login: String,
    emails: Vec<String>,
    #[serde(default)]
    at: Option<i64>, // Slack posts it then (Unix seconds), lgtm needn't be running; its thread is known once it's posted
}

/// DM each recipient: the mapping first, then their GitHub emails. Each PR gets one thread per person; later reviews
/// reply in it (a fresh DM starts a new thread if the old one is gone). `check`: a dry run that sends nothing, so the
/// submit panel can tell before you submit whether each recipient can be reached.
#[tauri::command]
pub async fn slack_notify(recipients: Vec<Recipient>, text: String, thread: String, check: Option<bool>) -> Result<Vec<Value>, String> {
    if recipients.len() > 10 || text.chars().count() > 4000 || !re(PR_REF).is_match(&thread) {
        return Err("Bad Slack request".into());
    }
    let users = config::read("config.json", true)?["slackUsers"].clone();
    let threads = Mutex::new(config::read("slack-threads.json", false).unwrap_or(json!({})));
    let dry = dry_run() || check == Some(true);
    let target = re(SLACK_TARGET);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    if recipients.iter().any(|r| r.at.is_some_and(|at| at <= now || at >= now + 120 * 86400)) {
        return Err("Bad Slack request".into());
    }
    let send = |args: Vec<String>, text: &str, at: Option<i64>| {
        let at = at.map(|a| a.to_string());
        let mut all: Vec<&str> = vec!["messages", if at.is_some() { "schedule" } else { "send" }];
        all.extend(args.iter().map(String::as_str));
        if let Some(a) = &at {
            all.extend(["--at", a]);
        }
        all.extend(["--message-file", "-", "--json"]);
        if dry {
            all.push("--dry-run");
        }
        slackcli(&all, Some(text))
    };
    let text = &text;
    let thread = &thread;
    let results: Vec<Value> = std::thread::scope(|s| {
        let handles: Vec<_> = recipients
            .iter()
            .map(|r| {
                let (send, threads, users, target) = (&send, &threads, &users, &target);
                s.spawn(move || {
                    let text = &mentions(text, r, users);
                    let key = format!("{thread}:{}", r.login);
                    let prev = threads.lock().unwrap()[&key].clone();
                    if let (Some(ch), Some(ts)) = (prev["channel"].as_str(), prev["ts"].as_str()) {
                        if re(r"^[CDG][A-Z0-9]+$").is_match(ch) && re(r"^\d+\.\d+$").is_match(ts) {
                            let out = send(vec![format!("--recipient-id={ch}"), format!("--thread-ts={ts}")], text, r.at);
                            if out.ok {
                                let sent = if dry { Value::Null } else { sent_of(&out.stdout, r.at) };
                                if !sent["ts"].is_null() {
                                    threads.lock().unwrap()[&key]["last"] = json!({ "channel": sent["channel"], "ts": sent["ts"] }); // to take back
                                }
                                return json!({ "login": r.login, "ok": true, "threaded": true, "at": r.at, "sent": sent });
                            }
                        }
                    }
                    let targets: Vec<String> = users[&r.login].as_str().map(String::from).into_iter().chain(r.emails.iter().cloned()).filter(|t| target.is_match(t)).collect();
                    if targets.is_empty() {
                        return json!({ "login": r.login, "ok": false, "error": format!("no Slack user known: map @{} in Settings → Slack people", r.login) });
                    }
                    let mut error = String::new();
                    for t in targets {
                        let out = send(vec![format!("--recipient-id={t}")], text, r.at);
                        if out.ok {
                            let sent = if dry { Value::Null } else { sent_of(&out.stdout, r.at) };
                            if !sent["ts"].is_null() {
                                // Who it's with too, for their name and picture on the PR (pr_threads).
                                threads.lock().unwrap()[&key] = json!({ "channel": sent["channel"], "ts": sent["ts"], "user": t, "last": { "channel": sent["channel"], "ts": sent["ts"] } });
                            }
                            return json!({ "login": r.login, "ok": true, "threaded": false, "at": r.at, "sent": sent });
                        }
                        error = out.error;
                    }
                    json!({ "login": r.login, "ok": false, "error": error })
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap_or(json!({ "ok": false, "error": "crashed" }))).collect()
    });
    if !dry {
        config::write("slack-threads.json", &threads.into_inner().unwrap())?;
    }
    Ok(results)
}

/// What a send put in Slack (slackcli --json): a message (channel, ts), or scheduled, its id until it's posted.
fn sent_of(stdout: &str, at: Option<i64>) -> Value {
    let Some(d) = parse_json(stdout) else { return Value::Null };
    let Some(ch) = d["channel_id"].as_str() else { return Value::Null };
    match (at, d["scheduled_message_id"].as_str(), d["ts"].as_str()) {
        (Some(_), Some(id), _) => json!({ "channel": ch, "scheduled": id }),
        (None, _, Some(ts)) => json!({ "channel": ch, "ts": ts }),
        _ => Value::Null,
    }
}

/// Take back the message lgtm last sent someone about a PR (a review ask undone or withdrawn): `sent` as slack_notify
/// gave it, else the last one kept with their thread. One that started the thread takes the thread with it. The
/// server's slackDelete().
#[tauri::command]
pub async fn slack_delete(pr: String, login: String, sent: Option<Value>) -> Result<Value, String> {
    if !re(PR_REF).is_match(&pr) || !re(r"^[\w.-]{1,100}$").is_match(&login) {
        return Err("Bad Slack request".into());
    }
    let mut threads = config::read("slack-threads.json", false).unwrap_or(json!({}));
    let key = format!("{pr}:{login}");
    let msg = sent.filter(|v| !v.is_null()).unwrap_or_else(|| threads[&key]["last"].clone());
    if msg.is_null() {
        return Ok(json!({ "ok": false, "error": "no message from LGTM to take back" }));
    }
    let ch = msg["channel"].as_str().unwrap_or("");
    if !re(r"^[CDG][A-Z0-9]+$").is_match(ch) {
        return Err("Bad Slack request".into());
    }
    let dry = dry_run();
    let out = if let Some(id) = msg["scheduled"].as_str() {
        if !re(r"^Q[A-Z0-9]+$").is_match(id) {
            return Err("Bad Slack request".into());
        }
        let mut args = vec!["messages", "delete-scheduled", id, "--yes", "--json"];
        if dry {
            args.push("--dry-run");
        }
        slackcli(&args, None)
    } else {
        let ts = msg["ts"].as_str().unwrap_or("");
        if !re(r"^\d+\.\d+$").is_match(ts) {
            return Err("Bad Slack request".into());
        }
        let (c, t) = (format!("--channel-id={ch}"), format!("--timestamp={ts}"));
        let mut args = vec!["messages", "delete", c.as_str(), t.as_str(), "--yes", "--json"];
        if dry {
            args.push("--dry-run");
        }
        let out = slackcli(&args, None);
        if !out.ok {
            // Some workspaces don't let people delete their messages; while it can still be edited, it's emptied to "-".
            let mut args = vec!["messages", "edit", c.as_str(), t.as_str(), "--message", "-", "--json"];
            if dry {
                args.push("--dry-run");
            }
            let e = slackcli(&args, None);
            if !e.ok {
                // Neither: a reply under it (in its thread) saying the ask is off.
                let root = match (threads[&key]["ts"].as_str(), threads[&key]["channel"].as_str()) {
                    (Some(r), Some(c)) if c == ch && re(r"^\d+\.\d+$").is_match(r) => r.to_string(),
                    _ => ts.to_string(),
                };
                let (rc, rt) = (format!("--recipient-id={ch}"), format!("--thread-ts={root}"));
                let mut args = vec!["messages", "send", rc.as_str(), rt.as_str(), "--message-file", "-", "--json"];
                if dry {
                    args.push("--dry-run");
                }
                let f = slackcli(&args, Some("No need to review this anymore, sorry for the noise."));
                if !f.ok {
                    return Ok(json!({ "ok": false, "error": format!("Slack lets LGTM neither delete it ({}) nor edit it ({}), and replying failed too ({}): delete it in Slack yourself", out.error, e.error, f.error) }));
                }
                if !dry && threads[&key]["last"]["ts"] == msg["ts"] {
                    threads[&key].as_object_mut().map(|m| m.remove("last"));
                    config::write("slack-threads.json", &threads)?;
                }
                return Ok(json!({ "ok": true, "followedUp": true }));
            }
            if !dry && threads[&key]["last"]["ts"] == msg["ts"] {
                threads[&key].as_object_mut().map(|m| m.remove("last"));
                config::write("slack-threads.json", &threads)?;
            }
            return Ok(json!({ "ok": true, "edited": true }));
        }
        out
    };
    if !out.ok {
        return Ok(json!({ "ok": false, "error": out.error }));
    }
    if !dry && msg["scheduled"].is_null() && threads[&key].is_object() {
        if threads[&key]["ts"] == msg["ts"] {
            threads.as_object_mut().map(|m| m.remove(&key));
        } else if threads[&key]["last"]["ts"] == msg["ts"] {
            threads[&key].as_object_mut().map(|m| m.remove("last"));
        }
        config::write("slack-threads.json", &threads)?;
    }
    Ok(json!({ "ok": true }))
}

// --- Slack people (Settings) ---

fn people() -> Result<Value, String> {
    let c = config::read("config.json", true)?;
    Ok(json!({ "mine": if c["slackUsers"].is_object() { c["slackUsers"].clone() } else { json!({}) } }))
}

/// Slack statuses ("🌴 Vacation", "Out sick") of GitHub people, through their Slack mapping, for picking a reviewer.
/// Asked fresh each time: statuses change during the day.
#[tauri::command]
pub async fn slack_presence(logins: Vec<String>) -> Result<Value, String> {
    let users = config::read("config.json", true).map(|c| c["slackUsers"].clone()).unwrap_or(Value::Null);
    let asks: Vec<(String, String)> = logins
        .into_iter()
        .take(20)
        .filter_map(|l| users[&l].as_str().filter(|id| re(r"^U[A-Z0-9]{6,}$").is_match(id)).map(|id| (l.clone(), id.to_string())))
        .collect();
    let found: Vec<(String, Value)> = std::thread::scope(|s| {
        let runs: Vec<_> = asks
            .iter()
            .map(|(l, id)| {
                s.spawn(move || {
                    let r = slackcli(&["users", "info", id, "--json"], None);
                    let u = if r.ok { parse_json(&r.stdout)? } else { return None };
                    let u = if u["user"].is_object() { u["user"].clone() } else { u };
                    let p = u["profile"].clone();
                    // Their name, picture (only one they set: Slack's default face says nothing) and time zone too.
                    let name = p["real_name"].as_str().filter(|s| !s.is_empty()).or(p["display_name"].as_str()).unwrap_or("");
                    let face = if p["is_custom_image"].as_bool().unwrap_or(false) { p["image_72"].as_str().unwrap_or("") } else { "" };
                    Some((l.clone(), json!({ "text": p["status_text"].as_str().unwrap_or(""), "emoji": p["status_emoji"].as_str().unwrap_or(""), "until": p["status_expiration"].as_i64().unwrap_or(0), "name": name, "face": face, "tz": u["tz"].as_str().unwrap_or(""), "gone": u["deleted"] == true })))
                })
            })
            .collect();
        runs.into_iter().filter_map(|h| h.join().ok().flatten()).collect()
    });
    Ok(Value::Object(found.into_iter().collect()))
}

#[tauri::command]
pub async fn slack_people_get() -> Result<Value, String> {
    people()
}

#[derive(Deserialize)]
pub struct Person {
    login: String,
    name: Option<String>,
    #[serde(default)]
    emails: Vec<String>,
    query: Option<String>, // a search typed in Settings, to find them by
    #[serde(default, rename = "emailOnly")]
    email_only: bool, // lgtm matching people by itself, which saves only what's certain: no searches
}

/// Best guesses for people without a mapping: an exact email match first, then their GitHub name, then their login's
/// first word, each only when Slack finds exactly one live person.
/// The Slack user a link or ID points to: a profile (…/team/U…), a user ID (U…, <@U…>), or a DM (…/archives/D…), whose
/// other member it is (the one that isn't you); the server's slackUserIn().
fn slack_user_in(q: &str) -> Option<String> {
    if let Some(c) = re(r"(?:/team/|^<?@?)(U[A-Z0-9]{6,})>?$").captures(q) {
        return Some(c[1].to_string());
    }
    let dm = re(r"(?:/archives/|^)(D[A-Z0-9]{6,})\b").captures(q)?[1].to_string();
    let me = cached(&SLACK_ME, || {
        let r = slackcli(&["auth", "whoami", "--json"], None);
        parse_json(&r.stdout).and_then(|v| v["user_id"].as_str().map(String::from))
    });
    let r = slackcli(&["conversations", "members", "list", &dm, "--json"], None);
    let members = parse_json(&r.stdout)?["members"].as_array()?.clone();
    members.iter().filter_map(|m| m.as_str()).find(|m| Some(*m) != me.as_deref()).map(String::from)
}
static SLACK_ME: OnceLock<Mutex<Option<String>>> = OnceLock::new(); // your own Slack user ID

#[tauri::command]
pub async fn slack_people_find(people: Vec<Person>) -> Result<Vec<Value>, String> {
    if people.len() > 50 {
        return Err("Bad request".into());
    }
    let (login_re, email_re) = (re(LOGIN), re(EMAIL));
    let one = |u: &Value, via: &str| {
        let label = [&u["real_name"], &u["profile"]["real_name"], &u["name"]].iter().find_map(|v| v.as_str().filter(|s| !s.is_empty())).unwrap_or("").to_string();
        json!({ "id": u["id"], "label": label, "display": u["profile"]["display_name"].as_str().unwrap_or(""), "via": via })
    };
    let mut out = vec![];
    for p in people.iter().filter(|p| login_re.is_match(&p.login)) {
        let mut found: Option<Value> = None;
        for email in p.emails.iter().take(5).filter(|e| email_re.is_match(e)) {
            let r = slackcli(&["users", "info", email, "--json"], None);
            let mut u = r.ok.then(|| parse_json(&r.stdout)).flatten().filter(|u| u["id"].is_string());
            // Slack looks people up by email for app tokens only: with a person's sign-in, a people search for it, and
            // the one whose email it is.
            if u.is_none() {
                let s = slackcli(&["search", "people", email, "--json", "--limit", "5"], None);
                u = s.ok.then(|| parse_json(&s.stdout)).flatten().and_then(|v| v["people"].as_array().cloned()).unwrap_or_default().into_iter().find(|x| x["profile"]["email"].as_str().is_some_and(|e| e.eq_ignore_ascii_case(email)));
            }
            if let Some(u) = u {
                if u["id"].is_string() && u["deleted"] != json!(true) {
                    found = Some(one(&u, "email"));
                    break;
                }
            }
        }
        let stem = p.login.split('@').next().unwrap_or("").split(['-', '_', '.']).next().unwrap_or("").to_string(); // a GitLab person's key is login@host
        // Who else it could be, when there's no single match, to pick from (and a search typed by hand, first).
        let mut candidates: Vec<Value> = vec![];
        // A Slack link or ID typed in: that person, a DM's other member, or a profile.
        let typed = p.query.clone().unwrap_or_default();
        let linked = slack_user_in(typed.trim());
        if let Some(id) = &linked {
            let r = slackcli(&["users", "info", id, "--json"], None);
            if let Some(u) = r.ok.then(|| parse_json(&r.stdout)).flatten() {
                if u["id"].is_string() && u["deleted"] != json!(true) {
                    candidates.push(one(&u, "search"));
                }
            }
        }
        let typed = if linked.is_some() { String::new() } else { typed };
        for (query, via) in [(typed, "search"), (p.name.clone().unwrap_or_default(), "name"), (stem, "username")] {
            if found.is_some() || p.email_only || query.trim().chars().count() < 2 || query.starts_with('-') {
                continue;
            }
            let q: String = query.chars().take(100).collect();
            let r = slackcli(&["search", "people", &q, "--json", "--limit", "5"], None);
            let live: Vec<Value> = if r.ok {
                parse_json(&r.stdout).and_then(|v| v["people"].as_array().cloned()).unwrap_or_default().into_iter().filter(|u| u["deleted"] != json!(true) && u["is_bot"] != json!(true)).collect()
            } else {
                vec![]
            };
            if live.len() == 1 && via != "search" {
                found = Some(one(&live[0], via));
            }
            for u in &live {
                if candidates.len() < 6 && !candidates.iter().any(|c| c["id"] == u["id"]) {
                    candidates.push(one(u, via));
                }
            }
        }
        let mut row = json!({ "login": p.login });
        if let Some(Value::Object(m)) = found {
            row.as_object_mut().unwrap().extend(m);
        } else if !candidates.is_empty() {
            row["candidates"] = json!(candidates);
        }
        out.push(row);
    }
    Ok(out)
}

/// Saves to the config; an empty ID removes the entry.
#[tauri::command]
pub async fn slack_people_save(map: HashMap<String, String>) -> Result<Value, String> {
    let (login_re, id_re) = (re(LOGIN), re(SLACK_ID));
    if map.is_empty() || map.len() > 100 || map.iter().any(|(l, id)| !login_re.is_match(l) || (!id.is_empty() && !id_re.is_match(id))) {
        return Err("Bad request".into());
    }
    let mut c = config::read("config.json", true)?;
    if !c.is_object() {
        c = json!({});
    }
    let mut mine: Map<String, Value> = c["slackUsers"].as_object().cloned().unwrap_or_default();
    for (l, id) in map {
        if id.is_empty() {
            mine.remove(&l);
        } else {
            mine.insert(l, Value::String(id));
        }
    }
    c["slackUsers"] = Value::Object(mine);
    config::write("config.json", &c)?;
    people()
}

// --- Claude Code sessions per PR (Settings → Claude Code) ---
// Same as the server's claudeSessions(): Claude desktop's record per Code session (desktop id, title, transcript id)
// plus the transcript's first prompt; a session belongs to the PRs linked in that prompt. Internal formats: if they
// change, this finds nothing rather than failing.

fn home() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default())
}

/// PR links and owner/repo#123 references in a text, as links; GitLab merge request links as they are.
pub fn prs_in(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for c in re(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)|https://([\w-]+(?:\.[\w-]+)+(?::\d+)?(?:/[\w.-]+){2,}?)/-/merge_requests/(\d+)|\b([\w.-]+/[\w.-]+)#(\d+)\b").captures_iter(text) {
        let url = match (c.get(3), c.get(4)) {
            (Some(path), Some(n)) => format!("https://{}/-/merge_requests/{}", path.as_str(), n.as_str()),
            _ => format!("https://github.com/{}/pull/{}", c.get(1).or(c.get(5)).unwrap().as_str(), c.get(2).or(c.get(6)).unwrap().as_str()),
        };
        if !out.contains(&url) {
            out.push(url);
        }
    }
    out
}

/// The first user message of a transcript (reading at most 4 MB to get there).
fn first_prompt(path: &std::path::Path) -> String {
    use std::io::Read;
    let Ok(f) = std::fs::File::open(path) else { return String::new() };
    let mut buf = Vec::new();
    let _ = f.take(4 << 20).read_to_end(&mut buf);
    for line in String::from_utf8_lossy(&buf).lines().filter(|l| l.contains("\"type\":\"user\"")) {
        if let Ok(v) = serde_json::from_str::<Value>(line) {
            let c = &v["message"]["content"];
            return match c {
                Value::String(s) => s.clone(),
                Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
                _ => String::new(),
            };
        }
    }
    String::new()
}

#[tauri::command]
pub async fn claude_sessions() -> Vec<Value> {
    let root = home().join("Library/Application Support/Claude/claude-code-sessions");
    let projects: Vec<std::path::PathBuf> = std::fs::read_dir(home().join(".claude/projects")).map(|d| d.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    let mut records = vec![];
    let mut stack = vec![(root, 0)];
    while let Some((dir, depth)) = stack.pop() {
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if p.is_dir() && depth < 3 {
                stack.push((p, depth + 1));
            } else if name.starts_with("local_") && name.ends_with(".json") {
                records.push(p);
            }
        }
    }
    let (id_re, cli_re) = (re(r"^local_[A-Za-z0-9-]{1,64}$"), re(r"^[\w-]+$"));
    let mut out: Vec<Value> = records
        .iter()
        .filter_map(|f| {
            let s: Value = serde_json::from_str(&std::fs::read_to_string(f).ok()?).ok()?;
            let (id, cli) = (s["sessionId"].as_str()?, s["cliSessionId"].as_str()?);
            if s["isArchived"] == json!(true) || !id_re.is_match(id) || !cli_re.is_match(cli) {
                return None;
            }
            let transcript = projects.iter().map(|d| d.join(format!("{cli}.jsonl"))).find(|t| t.exists())?;
            let prs = prs_in(&first_prompt(&transcript));
            let last = s["lastActivityAt"].as_str().and_then(|v| v.parse::<f64>().ok()).or(s["lastActivityAt"].as_f64()).unwrap_or(0.0);
            Some(json!({ "id": id, "cli": cli, "title": s["title"].as_str().unwrap_or(""), "lastActivityAt": last, "prs": prs }))
        })
        .collect();
    out.sort_by(|a, b| b["lastActivityAt"].as_f64().partial_cmp(&a["lastActivityAt"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// Whether a desktop session a PR links (a badge's) is on this Mac, with its title and last activity, as the server's
/// sessionHere(): the Claude app's record of it, or Codex's thread (its index, else its file, archived too).
#[tauri::command]
pub async fn session_here(agent: String, id: String) -> Value {
    fn find(dir: &std::path::Path, depth: u8, ok: &dyn Fn(&str) -> bool) -> Option<std::path::PathBuf> {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = e.path();
            if p.is_file() && ok(&e.file_name().to_string_lossy()) {
                return Some(p);
            }
            if p.is_dir() && depth > 0 {
                if let Some(f) = find(&p, depth - 1, ok) {
                    return Some(f);
                }
            }
        }
        None
    }
    if agent == "claude" && re(r"^local_[A-Za-z0-9-]{1,64}$").is_match(&id) {
        let name = format!("{id}.json");
        let s = find(&home().join("Library/Application Support/Claude/claude-code-sessions"), 3, &|n| n == name).and_then(|f| serde_json::from_str::<Value>(&std::fs::read_to_string(f).ok()?).ok());
        return s.map_or(Value::Null, |s| {
            let at = s["lastActivityAt"].as_str().and_then(|v| v.parse::<f64>().ok()).or(s["lastActivityAt"].as_f64()).unwrap_or(0.0);
            json!({ "title": s["title"].as_str().unwrap_or(""), "at": at, "archived": s["isArchived"] == json!(true) })
        });
    }
    if agent != "codex" || !re(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").is_match(&id) {
        return Value::Null;
    }
    let index = std::fs::read_to_string(codex_home().join("session_index.jsonl")).unwrap_or_default();
    if let Some(t) = index.lines().rev().filter(|l| l.contains(&format!("\"{id}\""))).find_map(|l| serde_json::from_str::<Value>(l).ok().filter(|t| t["id"] == id.as_str())) {
        let at = t["updated_at"].as_str().and_then(chrono_ms).unwrap_or(0);
        return json!({ "title": t["thread_name"].as_str().unwrap_or(""), "at": at });
    }
    let end = format!("-{id}.jsonl");
    for d in ["sessions", "archived_sessions"] {
        if let Some(f) = find(&codex_home().join(d), 4, &|n| n.ends_with(&end)) {
            let at = std::fs::metadata(f).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
            return json!({ "title": "", "at": at, "archived": d == "archived_sessions" });
        }
    }
    Value::Null
}

// --- A PR link on the clipboard (offered when the app comes to the front) ---
// Only the first PR link (GitHub's, or a GitLab merge request's) goes to the UI, never the rest of the clipboard.

pub fn pr_link(text: &str) -> Option<String> {
    re(r"https://github\.com/[\w.-]+/[\w.-]+/pull/\d+|https://[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:/[\w.-]+){2,}?/-/merge_requests/\d+").find(text).map(|m| m.as_str().to_string())
}

#[tauri::command]
pub async fn clipboard_pr() -> Option<String> {
    let out = std::process::Command::new("/usr/bin/pbpaste").output().ok()?;
    pr_link(&String::from_utf8_lossy(&out.stdout[..out.stdout.len().min(1 << 16)]))
}

/// Ask Claude: the page's prompt through Claude Code's CLI, without tools or a saved session (as the server's
/// agentText()). `on_text`: each piece of Claude's answer as it's written (Codex's comes whole, at the end).
#[tauri::command]
/// Its answer, and with a checkout read, the repo files it opened there (`read`, relative; a skill as "skill: name").
pub async fn agent_text(input: String, model: Option<String>, effort: Option<String>, agent: Option<String>, local: Option<Local>, keep: Option<bool>, on_text: tauri::ipc::Channel<String>) -> Result<Value, String> {
    if input.is_empty() || input.len() > 800_000 {
        return Err("Bad request for Claude".into());
    }
    // A checkout of the repo here: the agent reads it, with the prompt made for that. Claude restricted to it; Codex's
    // shell under a profile that reads only it (codex_text).
    let wt = local.as_ref().and_then(|l| review_worktree(l, None));
    let keep = keep == Some(true); // its session kept to open later (Settings → Coding agents)
    let mut session_id: Option<String> = None;
    let input = match (&wt, &local) {
        (Some(_), Some(l)) if !l.input.is_empty() && l.input.len() <= 800_000 => l.input.clone(),
        _ => input,
    };
    let cwd = wt.as_ref().map(|w| w.dir.clone());
    let mut read: Vec<String> = vec![];
    let mut tokens: u64 = 0;
    let p = provider(agent.as_deref().unwrap_or("claude")).ok_or("Bad request: no such agent")?;
    let res = (p.text)(&input, model, effort, cwd.clone(), &on_text, &mut read, keep, &mut session_id, &mut tokens);
    if let Some(w) = wt {
        w.done();
    }
    // The session kept: its agent, id, and where it ran (the review's copy: made again there to open it).
    let session = session_id.map(|id| match (&cwd, &local) {
        (Some(d), Some(l)) => json!({ "agent": p.id, "id": id, "dir": d, "repo": l.repo, "sha": l.sha }),
        _ => json!({ "agent": p.id, "id": id }),
    });
    res.map(|text| json!({ "text": text, "read": if cwd.is_some() { json!(read) } else { Value::Null }, "session": session, "tokens": tokens }))
}

/// A path inside `dir` (as given, or as macOS resolves /var to /private/var), relative to it; None outside it.
fn rel_to(dir: &str, p: &str) -> Option<String> {
    let full = if p.starts_with('/') { std::path::PathBuf::from(p) } else { std::path::Path::new(dir).join(p) };
    let mut parts: Vec<String> = vec![];
    for c in full.components() {
        match c {
            std::path::Component::ParentDir => {
                parts.pop();
            }
            std::path::Component::Normal(x) => parts.push(x.to_string_lossy().to_string()),
            _ => {}
        }
    }
    let n = format!("/{}", parts.join("/"));
    let real = std::fs::canonicalize(dir).map(|r| r.to_string_lossy().to_string()).unwrap_or_default();
    [dir.to_string(), real].iter().filter(|d| !d.is_empty()).find_map(|d| n.strip_prefix(&format!("{d}/")).map(String::from))
}

/// `tokens`: what it used, as its own usage report says: input, cache writes and output (cache reads, re-reading the
/// same context at a tenth of the price, left out). The server's usedTokens().
fn claude_text(input: &str, model: Option<String>, effort: Option<String>, cwd: Option<String>, on_text: &tauri::ipc::Channel<String>, read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    // The model and effort Settings picked for this prompt; none, Claude Code's own.
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    if model.as_deref().is_some_and(|m| !re(r"^[\w.\[\]-]{1,80}$").is_match(m)) || effort.as_deref().is_some_and(|e| !["low", "medium", "high", "xhigh", "max"].contains(&e)) {
        return Err("Bad request for Claude".into());
    }
    let mut args = vec!["-p"];
    if cwd.is_some() {
        args.extend(["--restricted", "--tools", "Read,Grep,Glob,Skill", "--allowedTools", "Read,Grep,Glob,Skill", "--strict-mcp-config"]);
    } else {
        args.extend(["--tools", ""]);
    }
    let id = keep.then(new_uuid);
    match id.as_deref() {
        Some(i) => args.extend(["--session-id", i]),
        None => args.push("--no-session-persistence"),
    }
    *session_id = id.clone();
    args.extend(["--output-format", "stream-json", "--verbose", "--include-partial-messages"]);
    if let Some(m) = model.as_deref() {
        args.extend(["--model", m]);
    }
    if let Some(e) = effort.as_deref() {
        args.extend(["--effort", e]);
    }
    let (mut text, mut result) = (String::new(), Value::Null);
    let secs = if cwd.is_some() { 600 } else { 300 }; // reading the repo takes longer
    let out = crate::cli::run_lines_in("claude", &args, input, std::time::Duration::from_secs(secs), cwd.as_deref(), |line| {
        let Ok(e) = serde_json::from_str::<Value>(line) else { return };
        if e["type"] == "stream_event" && e["event"]["delta"]["type"] == "text_delta" {
            let d = e["event"]["delta"]["text"].as_str().unwrap_or("");
            text.push_str(d);
            let _ = on_text.send(d.to_string());
        } else if e["type"] == "result" {
            result = e;
        } else if e["type"] == "rate_limit_event" {
            *CLAUDE_LIMITS.lock().unwrap() = Some(e["rate_limit_info"]["unifiedWindows"].clone());
        } else if let (Some(dir), "assistant") = (cwd.as_deref(), e["type"].as_str().unwrap_or("")) {
            for c in e["message"]["content"].as_array().into_iter().flatten() {
                let f = match (c["type"].as_str(), c["name"].as_str()) {
                    (Some("tool_use"), Some("Read")) => c["input"]["file_path"].as_str().and_then(|p| rel_to(dir, p)),
                    (Some("tool_use"), Some("Skill")) => c["input"]["skill"].as_str().map(|n| format!("skill: {n}")),
                    _ => None,
                };
                if let Some(f) = f {
                    if !read.contains(&f) {
                        read.push(f);
                    }
                }
            }
        }
    });
    let u = &result["usage"];
    *tokens = ["input_tokens", "cache_creation_input_tokens", "output_tokens"].iter().map(|k| u[*k].as_u64().unwrap_or(0)).sum();
    if out.missing {
        return Err("Claude Code isn't installed (see claude.com/code), or not on the PATH".into());
    }
    if !out.ok || result["is_error"] == true {
        let mut last = last_line(&plain(&out.stderr));
        if last.is_empty() {
            last = last_line(result["result"].as_str().unwrap_or("Claude Code stopped"));
        }
        if re(r"(?i)authenticat|log ?in|oauth|unauthori[sz]ed").is_match(&last) {
            return Err("Claude Code isn't signed in: run `claude` in Terminal and sign in (/login), then try again".into());
        }
        return Err(last);
    }
    Ok(result["result"].as_str().map(String::from).unwrap_or(text).trim().to_string())
}

/// The same through Antigravity's CLI (agy), as the server's antigravityText(): no writes, commands, web or MCP servers
/// (deny rules, for this run only); outside `auto` mode it reads only its folder, the review's copy of the repo (a read
/// elsewhere is refused, which ends its run). With none, an empty folder and no reads. Its conversation is removed after
/// unless kept. `tokens`: its usage's total (input less cache reads, and output).
fn antigravity_text(input: &str, model: Option<String>, effort: Option<String>, cwd: Option<String>, on_text: &tauri::ipc::Channel<String>, read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    if model.as_deref().is_some_and(|m| !re(r"^[\w.\[\]-]{1,80}$").is_match(m)) || effort.as_deref().is_some_and(|e| !["none", "low", "medium", "high", "xhigh", "max"].contains(&e)) {
        return Err("Bad request for Antigravity".into());
    }
    let mut deny = vec!["write_file(*)", "command(*)", "unsandboxed(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];
    let empty = std::env::temp_dir().join(format!("lgtm-agy-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
    let dir = match cwd.as_deref() {
        Some(d) => d.to_string(),
        None => {
            deny.push("read_file(*)");
            std::fs::create_dir_all(&empty).map_err(|e| e.to_string())?;
            empty.to_string_lossy().to_string()
        }
    };
    let settings = json!({ "agentMode": "", "permissions": { "deny": deny } }).to_string();
    let mut args = vec!["--output-format", "stream-json", "--disable-slash-commands", "--settings", &settings];
    if let Some(m) = model.as_deref() {
        args.extend(["--model", m]);
    }
    if let Some(e) = effort.as_deref() {
        args.extend(["--effort", e]);
    }
    let (mut text, mut result, mut id) = (String::new(), Value::Null, None::<String>);
    let secs = if cwd.is_some() { 600 } else { 300 };
    let out = crate::cli::run_lines_in("agy", &args, input, std::time::Duration::from_secs(secs), Some(&dir), |line| {
        let Ok(e) = serde_json::from_str::<Value>(line) else { return };
        let u = &e["step_update"];
        if id.is_none() {
            id = [&e["conversation_id"], &u["conversation_id"], &e["result"]["conversation_id"]].iter().find_map(|v| v.as_str().filter(|s| !s.is_empty()).map(String::from));
        }
        if u["step_type"] == "agent_response" {
            if let Some(d) = u["text_delta"].as_str().filter(|d| !d.is_empty()) {
                text.push_str(d);
                let _ = on_text.send(d.to_string());
            }
        } else if u["step_type"] == "tool" && u["state"] == "DONE" && u["tool_name"] == "read_file" {
            if let Some(f) = cwd.as_deref().and_then(|c| u["tool_info"]["parameters"]["Path"].as_str().and_then(|p| rel_to(c, p))) {
                if !read.contains(&f) {
                    read.push(f);
                }
            }
        } else if e["event"] == "result" {
            result = e["result"].clone();
        }
    });
    if cwd.is_none() {
        let _ = std::fs::remove_dir_all(&empty);
    }
    match (&id, keep) {
        (Some(_), true) => *session_id = id.clone(),
        (Some(i), false) => {
            let i = i.clone();
            std::thread::spawn(move || crate::cli::run("agy", &["conversations", "clean", "--yes", &i], None, std::time::Duration::from_secs(30)));
        }
        _ => {}
    }
    *tokens = result["usage"]["total_tokens"].as_u64().unwrap_or(0);
    if out.missing {
        return Err("Antigravity's CLI isn't installed (brew install --cask antigravity-cli), or not on the PATH".into());
    }
    if !out.ok || result["status"] != "SUCCESS" {
        let stderr = plain(&out.stderr);
        let last = result["error"].as_str().filter(|e| !e.is_empty()).map(String::from).unwrap_or_else(|| stderr.lines().filter(|l| !l.starts_with("AGY_ERROR") && !l.trim().is_empty()).last().unwrap_or("Antigravity stopped").to_string());
        if re(r"(?i)authenticat|log ?in|sign ?in|unauthori[sz]ed").is_match(&last) {
            return Err("Antigravity isn't signed in: run `agy` in Terminal and sign in, then try again".into());
        }
        return Err(last.trim_start_matches("error: ").to_string());
    }
    let answer = result["response"].as_str().map(String::from).unwrap_or(text).trim().to_string();
    let denied: Vec<&str> = result["denied_actions"].as_array().into_iter().flatten().filter_map(|a| a["action"].as_str()).collect();
    if answer.is_empty() && !denied.is_empty() {
        return Err(format!("Antigravity stopped: it wasn't let {} outside the PR", denied.join(", ")));
    }
    Ok(answer)
}

/// A fresh empty folder for a run with no copy of the repo (removed after).
fn empty_dir(tag: &str) -> Result<std::path::PathBuf, String> {
    let d = std::env::temp_dir().join(format!("lgtm-{tag}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

/// The same through OpenCode (`opencode run`), as the server's opencodeText(): locked down by a config for this run only
/// (a private server, --standalone, as its shared one ignores it): everything denied but read, glob and grep in its
/// folder (the review's copy of the repo), and with no copy, an empty folder and nothing at all; the repo's own config
/// and Claude Code's files not read. Its session is deleted after unless kept.
fn opencode_lock(read: bool) -> String {
    let tools = ["read", "glob", "grep"];
    let mut policies = vec![json!({ "action": "tool.use", "resource": "*", "effect": "deny" })];
    let mut agent = vec![json!({ "action": "*", "resource": "*", "effect": "deny" })];
    if read {
        policies.extend(tools.iter().map(|t| json!({ "action": "tool.use", "resource": format!("{t}:*"), "effect": "allow" })));
        agent.extend(tools.iter().map(|t| json!({ "action": t, "resource": "*", "effect": "allow" })));
        agent.push(json!({ "action": "external_directory", "resource": "*", "effect": "deny" }));
    }
    policies.extend(["mcp.use", "plugin.use", "skill.use", "experimental.server.pair"].iter().map(|a| json!({ "action": a, "resource": "*", "effect": "deny" })));
    json!({ "update": "disable", "snapshots": false, "default_agent": "lgtm", "permissions": [{ "action": "*", "resource": "*", "effect": "deny" }], "policies": policies, "agents": { "lgtm": { "description": "lgtm read-only reviewer", "mode": "primary", "permissions": agent } } }).to_string()
}
fn opencode_text(input: &str, model: Option<String>, effort: Option<String>, cwd: Option<String>, on_text: &tauri::ipc::Channel<String>, read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    if model.as_deref().is_some_and(|m| !re(r"^[\w.-]{1,40}/[\w.:\[\]-]{1,100}$").is_match(m)) || effort.as_deref().is_some_and(|e| !re(r"^[\w-]{1,20}$").is_match(e)) {
        return Err("Bad request for OpenCode".into());
    }
    let empty = if cwd.is_none() { Some(empty_dir("oc")?) } else { None };
    let dir = cwd.clone().unwrap_or_else(|| empty.as_ref().unwrap().to_string_lossy().to_string());
    let lock = opencode_lock(cwd.is_some());
    let pick = model.map(|m| effort.map(|e| format!("{m}#{e}")).unwrap_or(m));
    let mut args = vec!["run", "--standalone", "--format", "json", "--agent", "lgtm", "--title", "lgtm review"];
    if let Some(m) = pick.as_deref() {
        args.extend(["-m", m]);
    }
    let env = [("OPENCODE_CONFIG", ""), ("OPENCODE_CONFIG_CONTENT", lock.as_str()), ("OPENCODE_DISABLE_PROJECT_CONFIG", "1"), ("OPENCODE_DISABLE_CLAUDE_CODE", "1"), ("OPENCODE_DISABLE_AUTOUPDATE", "1")];
    let (mut text, mut error, mut id) = (String::new(), None::<String>, None::<String>);
    *tokens = 0;
    let secs = if cwd.is_some() { 600 } else { 300 };
    let out = crate::cli::run_lines_env("opencode", &args, input, std::time::Duration::from_secs(secs), Some(&dir), &env, |line| {
        let Ok(e) = serde_json::from_str::<Value>(line) else { return };
        if id.is_none() {
            id = e["sessionID"].as_str().map(String::from);
        }
        let p = &e["part"];
        match e["type"].as_str() {
            Some("step_start") => text.clear(), // the answer is the last step's text
            Some("text") => {
                if let Some(t) = p["text"].as_str().filter(|t| !t.is_empty()) {
                    text.push_str(t);
                    let _ = on_text.send(t.to_string());
                }
            }
            Some("tool_use") if p["tool"] == "read" && p["state"]["status"] == "completed" => {
                let i = &p["state"]["input"];
                if let Some(f) = cwd.as_deref().and_then(|c| i["path"].as_str().or(i["filePath"].as_str()).and_then(|x| rel_to(c, x))) {
                    if !read.contains(&f) {
                        read.push(f);
                    }
                }
            }
            Some("step_finish") => *tokens += ["input", "output", "reasoning"].iter().map(|k| p["tokens"][k].as_u64().unwrap_or(0)).sum::<u64>(),
            Some("error") => error = e["error"]["message"].as_str().or(e["error"]["type"].as_str()).map(String::from).or(Some("OpenCode failed".into())),
            _ => {}
        }
    });
    match (&id, keep) {
        (Some(_), true) => *session_id = id.clone(),
        (Some(i), false) => {
            let _ = crate::cli::run_in("opencode", &["session", "delete", i], None, std::time::Duration::from_secs(30), Some(&dir));
        }
        _ => {}
    }
    if let Some(d) = empty {
        let _ = std::fs::remove_dir_all(d);
    }
    if out.missing {
        return Err("OpenCode's CLI isn't installed (brew install opencode), or not on the PATH".into());
    }
    if let Some(e) = error {
        return Err(e);
    }
    if !out.ok {
        return Err(last_line(&plain(&out.stderr)));
    }
    Ok(text.trim().to_string())
}
/// OpenCode's models (`opencode models`: provider/model), named by their model; null when it can't say.
fn opencode_models() -> Value {
    let o = run("opencode", &["--standalone", "models"], None, std::time::Duration::from_secs(30));
    let ok = re(r"^[\w.-]{1,40}/[\w.:\[\]-]{1,100}$");
    let all: Vec<Value> = o.stdout.lines().map(str::trim).filter(|l| ok.is_match(l)).map(|l| json!({ "id": l, "name": l.split_once('/').map(|x| x.1).unwrap_or(l), "efforts": [] })).collect();
    if !o.ok || all.is_empty() { Value::Null } else { Value::Array(all) }
}

/// The same through Grok's CLI, as the server's grokText(): its tools cut to reading (none with no copy of the repo),
/// everything else disallowed and denied too (deny wins over the allow rules it takes from Claude Code's settings), in
/// its `minimal` sandbox, asking nothing (dontAsk), Claude Code's and Cursor's MCP servers, hooks, rules and skills not
/// loaded. Its session is deleted after unless kept.
const GROK_OFF: &str = "run_terminal_cmd,search_replace,write,web_search,web_fetch,task,Agent,Shell,StrReplace,EditNotebook,Delete,Execute,CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources,GenerateImage,GenerateVideo,image_gen,search_tool,use_tool,ask_user_question,AskQuestion,send_feedback,SendFeedback,exit_plan_mode,SwitchMode";
const GROK_EFFORTS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
fn grok_env() -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = ["CLAUDE", "CURSOR"].iter().flat_map(|w| ["AGENTS", "HOOKS", "MCPS", "RULES", "SKILLS"].map(|k| (format!("GROK_{w}_{k}_ENABLED"), "false".to_string()))).collect();
    env.extend([("GROK_DISABLE_AUTOUPDATER", "1"), ("GROK_MEMORY", "0"), ("GROK_SUBAGENTS", "0"), ("GROK_WEB_FETCH", "0"), ("GROK_WORKFLOWS", "0"), ("GROK_SANDBOX", "minimal")].map(|(k, v)| (k.to_string(), v.to_string())));
    env
}
fn grok_text(input: &str, model: Option<String>, effort: Option<String>, cwd: Option<String>, on_text: &tauri::ipc::Channel<String>, read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    if model.as_deref().is_some_and(|m| !re(r"^[\w.\[\]-]{1,80}$").is_match(m)) || effort.as_deref().is_some_and(|e| !GROK_EFFORTS.contains(&e)) {
        return Err("Bad request for Grok".into());
    }
    let empty = if cwd.is_none() { Some(empty_dir("grok")?) } else { None };
    let dir = cwd.clone().unwrap_or_else(|| empty.as_ref().unwrap().to_string_lossy().to_string());
    let off = if cwd.is_some() { GROK_OFF.to_string() } else { format!("{GROK_OFF},read_file,grep,list_dir") };
    let mut args: Vec<String> = ["-p", "-", "--cwd", &dir, "--output-format", "streaming-json", "--permission-mode", "dontAsk", "--sandbox", "minimal", "--max-turns", "60", "--no-memory", "--no-subagents", "--no-plan", "--disable-web-search", "--tools", if cwd.is_some() { "read_file,grep,list_dir" } else { "todo_write" }, "--disallowed-tools", &off].iter().map(|s| s.to_string()).collect();
    let mut deny = vec!["Bash", "Edit", "Write", "WebFetch", "WebSearch", "MCPTool(*)", "Read(~/.grok/**)"];
    if cwd.is_none() {
        deny.extend(["Read", "Grep"]);
    }
    for d in deny {
        args.extend(["--deny".to_string(), d.to_string()]);
    }
    if let Some(m) = model {
        args.extend(["-m".to_string(), m]);
    }
    if let Some(e) = effort {
        args.extend(["--reasoning-effort".to_string(), e]);
    }
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    let env = grok_env();
    let envs: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let (mut text, mut end, mut error) = (String::new(), Value::Null, None::<String>);
    let secs = if cwd.is_some() { 600 } else { 300 };
    let out = crate::cli::run_lines_env("grok", &argv, input, std::time::Duration::from_secs(secs), Some(&dir), &envs, |line| {
        let Ok(e) = serde_json::from_str::<Value>(line) else { return };
        match e["type"].as_str() {
            Some("text") => {
                if let Some(t) = e["data"].as_str().filter(|t| !t.is_empty()) {
                    text.push_str(t);
                    let _ = on_text.send(t.to_string());
                }
            }
            Some("tool_call") => text.clear(), // what it said before a tool isn't the answer
            Some("tool_call_update") if e["status"] == "completed" => {
                if let Some(f) = cwd.as_deref().and_then(|c| e["rawOutput"]["FileContent"]["absolute_path"].as_str().and_then(|x| rel_to(c, x))) {
                    if !read.contains(&f) {
                        read.push(f);
                    }
                }
            }
            Some("end") => end = e,
            Some("error") => error = Some(e["message"].as_str().unwrap_or("Grok failed").to_string()),
            _ => {}
        }
    });
    let id = end["sessionId"].as_str().map(String::from);
    match (&id, keep) {
        (Some(_), true) => *session_id = id.clone(),
        (Some(i), false) => {
            let i = i.clone();
            std::thread::spawn(move || crate::cli::run_env("grok", &["sessions", "delete", &i], None, std::time::Duration::from_secs(30), &[("GROK_SANDBOX", "minimal")]));
        }
        _ => {}
    }
    if let Some(d) = empty {
        let _ = std::fs::remove_dir_all(d);
    }
    let u = &end["usage"];
    *tokens = ["input_tokens", "output_tokens", "reasoning_tokens"].iter().map(|k| u[k].as_u64().unwrap_or(0)).sum();
    if out.missing {
        return Err("Grok's CLI isn't installed (brew install --cask grok-build), or not on the PATH".into());
    }
    if !out.ok || error.is_some() || end.is_null() {
        let last = error.unwrap_or_else(|| last_line(&plain(&out.stderr)));
        if re(r"(?i)not logged in|unauthori[sz]ed|log ?in").is_match(&last) {
            return Err("Grok isn't signed in: run `grok login` in Terminal, then try again".into());
        }
        return Err(last);
    }
    if let Some(r) = end["stopReason"].as_str().filter(|r| *r != "end_turn") {
        return Err(format!("Grok stopped: {}", r.replace('_', " ")));
    }
    Ok(text.trim().to_string())
}
/// Grok's models as its CLI last fetched them (~/.grok/agent-host/models_cache.json), with the efforts each takes.
fn grok_models() -> Value {
    let Some(d) = std::fs::read_to_string(home().join(".grok").join("agent-host").join("models_cache.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return Value::Null };
    let ok = re(r"^[\w.\[\]-]{1,80}$");
    let all: Vec<Value> = d["models"].as_object().into_iter().flat_map(|m| m.values()).filter(|m| m["supportsAgent"] == true && m["name"].as_str().is_some_and(|n| ok.is_match(n))).map(|m| {
        let efforts: Vec<Value> = m["parameterDefinitions"].as_array().into_iter().flatten().filter(|p| p["id"] == "reasoning_effort").flat_map(|p| p["parameterType"]["enumParameter"]["values"].as_array().cloned().unwrap_or_default()).filter_map(|v| v["value"].as_str().filter(|e| GROK_EFFORTS.contains(e)).map(|e| json!(e))).collect();
        json!({ "id": m["name"], "name": m["clientDisplayName"].as_str().or(m["name"].as_str()), "efforts": efforts })
    }).collect();
    if all.is_empty() { Value::Null } else { Value::Array(all) }
}

/// The same through Kiro's CLI (`kiro-cli login`), as the server's kiroText(): its v2 engine, pinned (v3 loads a folder's
/// own hooks, agents and MCP servers), under an agent lgtm writes into the folder it runs in: no tools but reading and
/// searching, those only inside that folder (anything else needs an approval, which a run on its own refuses), no MCP
/// servers. Without a copy of the repo, no tools at all. It counts credits, not tokens: its `tokens` are thousandths of a
/// credit, so a daily limit works the same.
const KIRO_EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
fn kiro_text(input: &str, model: Option<String>, effort: Option<String>, cwd: Option<String>, on_text: &tauri::ipc::Channel<String>, read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    if model.as_deref().is_some_and(|m| !re(r"^[\w.\[\]-]{1,80}$").is_match(m)) || effort.as_deref().is_some_and(|e| !KIRO_EFFORTS.contains(&e)) {
        return Err("Bad request for Kiro".into());
    }
    let empty = if cwd.is_none() { Some(empty_dir("kiro")?) } else { None };
    let dir = std::fs::canonicalize(cwd.clone().map(std::path::PathBuf::from).unwrap_or_else(|| empty.clone().unwrap())).map_err(|e| e.to_string())?.to_string_lossy().to_string();
    let tools: &[&str] = if cwd.is_some() { &["read", "grep", "glob"] } else { &[] };
    let inside = json!({ "allowedPaths": [format!("{dir}/**")] });
    let settings: Map<String, Value> = tools.iter().map(|t| (t.to_string(), inside.clone())).collect();
    let agents = std::path::Path::new(&dir).join(".kiro").join("agents");
    std::fs::create_dir_all(&agents).map_err(|e| e.to_string())?;
    let config = json!({ "name": "lgtm-review", "description": "lgtm: reads this folder only", "prompt": null, "mcpServers": {}, "tools": tools, "toolAliases": {}, "allowedTools": [], "resources": [], "hooks": {}, "toolsSettings": settings, "includeMcpJson": false, "model": null });
    std::fs::write(agents.join("lgtm-review.json"), config.to_string()).map_err(|e| e.to_string())?;
    let mut args = vec!["chat", "--no-interactive", "--agent", "lgtm-review", "--agent-engine", "v2", "--output-format", "stream-json", "--wrap", "never"];
    if let Some(m) = model.as_deref() {
        args.extend(["--model", m]);
    }
    if let Some(e) = effort.as_deref() {
        args.extend(["--effort", e]);
    }
    let (mut text, mut end, mut credits) = (String::new(), Value::Null, 0.0);
    let secs = if cwd.is_some() { 600 } else { 300 };
    let out = crate::cli::run_lines_in("kiro-cli", &args, input, std::time::Duration::from_secs(secs), Some(&dir), |line| {
        let Ok(e) = serde_json::from_str::<Value>(line) else { return };
        if e["type"] == "metadata" {
            // Each turn's own.
            credits += e["data"]["meteringUsage"].as_array().into_iter().flatten().filter(|m| m["unit"] == "credit").filter_map(|m| m["value"].as_f64()).sum::<f64>();
            return;
        }
        if e["type"] == "runFinished" {
            end = e["data"].clone();
            return;
        }
        let u = &e["data"]["update"];
        match u["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => {
                if let Some(t) = u["content"]["text"].as_str().filter(|t| !t.is_empty()) {
                    text.push_str(t);
                    let _ = on_text.send(t.to_string());
                }
            }
            Some("tool_call") => text.clear(), // what it said before a tool isn't the answer
            Some("tool_call_update") => {
                text.clear();
                if cwd.is_none() || u["kind"] != "read" || u["status"] != "completed" {
                    return;
                }
                for o in u["rawInput"]["operations"].as_array().into_iter().flatten() {
                    if let Some(f) = o["path"].as_str().and_then(|p| rel_to(&dir, p)) {
                        if !read.contains(&f) {
                            read.push(f);
                        }
                    }
                }
            }
            _ => {}
        }
    });
    *tokens = (credits * 1000.0).round() as u64;
    let id = end["sessionId"].as_str().map(String::from);
    match (&id, keep) {
        (Some(_), true) => *session_id = id.clone(),
        (Some(i), false) => {
            let _ = crate::cli::run_lines_in("kiro-cli", &["chat", "--delete-session", i], "", std::time::Duration::from_secs(30), Some(&dir), |_| {});
        }
        _ => {}
    }
    if let Some(d) = empty {
        let _ = std::fs::remove_dir_all(d);
    }
    if out.missing {
        return Err("Kiro's CLI isn't installed (brew install --cask kiro-cli), or not on the PATH".into());
    }
    if !out.ok || end["status"] != "success" {
        let last = end["error"]["message"].as_str().or(end["error"].as_str()).map(String::from).unwrap_or_else(|| last_line(&plain(&out.stderr)));
        if re(r"(?i)not logged in|log ?in|unauthori[sz]ed").is_match(&last) {
            return Err("Kiro isn't signed in: run `kiro-cli login` in Terminal, then try again".into());
        }
        return Err(last);
    }
    // Its finalText has what it said before its tools too.
    Ok(Some(text.trim().to_string()).filter(|t| !t.is_empty()).or(end["finalText"].as_str().map(|t| t.trim().to_string())).unwrap_or_default())
}
// Kiro's models (`kiro-cli chat --list-models`): those it offers your account.
fn kiro_models() -> Value {
    let o = run("kiro-cli", &["chat", "--list-models", "--format", "json"], None, std::time::Duration::from_secs(20));
    let ok = re(r"^[\w.\[\]-]{1,80}$");
    let all: Vec<Value> = serde_json::from_str::<Value>(&o.stdout).ok().and_then(|d| d["models"].as_array().cloned()).unwrap_or_default().into_iter().filter(|m| m["model_id"].as_str().is_some_and(|i| ok.is_match(i))).map(|m| json!({ "id": m["model_id"], "name": m["model_name"].as_str().or(m["model_id"].as_str()) })).collect();
    if all.is_empty() { Value::Null } else { Value::Array(all) }
}

/// The same through Hermes Agent (`hermes chat`, run by its gateway with the provider and model set up in it), as the
/// server's hermesText(): no tools at all (its file tools can't be kept to reading), so the PR's text only, never a copy of
/// the repo; the repo's rules and its memory and skills not loaded. 30 minutes, for local models. Its session is deleted
/// after unless kept.
const HERMES_EFFORTS: [&str; 8] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
fn hermes_text(input: &str, model: Option<String>, effort: Option<String>, _cwd: Option<String>, on_text: &tauri::ipc::Channel<String>, _read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    if model.as_deref().is_some_and(|m| !re(r"^[\w.\[\]-]{1,80}$").is_match(m)) || effort.as_deref().is_some_and(|e| !HERMES_EFFORTS.contains(&e)) {
        return Err("Bad request for Hermes".into());
    }
    let empty = empty_dir("hermes")?;
    let dir = empty.to_string_lossy().to_string();
    let mut args = vec!["chat", "--query-file", "-", "--format", "stream-json", "-t", "", "--ignore-rules", "--max-turns", "3", "--in", &dir];
    if let Some(m) = model.as_deref() {
        args.extend(["-m", m]);
    }
    if let Some(e) = effort.as_deref() {
        args.extend(["--reasoning", e]);
    }
    let (mut text, mut result) = (String::new(), Value::Null);
    let out = crate::cli::run_lines_in("hermes", &args, input, std::time::Duration::from_secs(1800), Some(&dir), |line| {
        let Ok(e) = serde_json::from_str::<Value>(line) else { return };
        if e["type"] == "text" {
            if let Some(t) = e["text"].as_str().filter(|t| !t.is_empty()) {
                text.push_str(t);
                let _ = on_text.send(t.to_string());
            }
        } else if e["type"] == "result" {
            result = e;
        }
    });
    let _ = std::fs::remove_dir_all(&empty);
    let id = result["session_id"].as_str().filter(|s| !s.is_empty()).map(String::from);
    match (&id, keep) {
        (Some(_), true) => *session_id = id.clone(),
        (Some(i), false) => {
            let i = i.clone();
            std::thread::spawn(move || run("hermes", &["sessions", "delete", &i, "--yes"], None, std::time::Duration::from_secs(30)));
        }
        _ => {}
    }
    *tokens = result["tokens"]["input"].as_u64().unwrap_or(0) + result["tokens"]["output"].as_u64().unwrap_or(0);
    if out.missing {
        return Err("Hermes isn't installed, or not on the PATH".into());
    }
    if let Some(e) = result["error"].as_str().filter(|e| !e.is_empty()) {
        return Err(e.to_string());
    }
    if !out.ok || result.is_null() || result["exit_code"].as_i64().unwrap_or(0) != 0 {
        return Err(last_line(&plain(&out.stderr)));
    }
    Ok(result["text"].as_str().map(String::from).unwrap_or(text).trim().to_string())
}

/// Antigravity's models (`agy models`: "<id>\t<label>"), one per model with its efforts from the ids that end in one; null
/// when it can't say (not signed in). The server's antigravityModels().
fn antigravity_models() -> Value {
    let o = crate::cli::run("agy", &["models"], None, std::time::Duration::from_secs(15));
    if !o.ok {
        return Value::Null;
    }
    let suffix = re(r"^(.+)-(none|low|medium|high|xhigh|max)$");
    let mut models: Vec<Value> = vec![];
    for (id, label) in o.stdout.lines().filter_map(|l| l.split_once('\t')) {
        let (base, effort) = suffix.captures(id).map(|c| (c[1].to_string(), Some(c[2].to_string()))).unwrap_or((id.to_string(), None));
        let name = if effort.is_some() { re(r"\s*\([^)]*\)$").replace(label, "").to_string() } else { label.to_string() };
        let at = models.iter().position(|m| m["id"] == base.as_str()).unwrap_or_else(|| {
            models.push(json!({ "id": base, "name": name, "efforts": [] }));
            models.len() - 1
        });
        if let Some(e) = effort {
            models[at]["efforts"].as_array_mut().unwrap().push(json!(e));
        }
    }
    if models.is_empty() { Value::Null } else { Value::Array(models) }
}

/// A repo to read for a review: "owner/name" (GitHub) or "host/group/name" (GitLab), the PR's base commit, the folder
/// Settings names for it, and the prompt for reading it there.
#[derive(Deserialize)]
pub struct Local {
    repo: String,
    sha: String,
    folder: Option<String>,
    input: String,
}

fn git(dir: &str, args: &[&str]) -> Result<String, String> {
    let mut all = vec!["-C", dir];
    all.extend(args);
    let out = run_env("git", &all, None, std::time::Duration::from_secs(120), &[("GIT_TERMINAL_PROMPT", "0")]);
    if out.ok { Ok(out.stdout) } else { Err(last_line(&out.stderr)) }
}

static FOLDERS: OnceLock<Mutex<(u64, Vec<String>)>> = OnceLock::new();
/// Where you've worked, newest first, from the tools' own records (so wherever they put things, on any machine): Claude
/// desktop's sessions (originCwd, cwd), Claude Code's transcripts ($CLAUDE_CONFIG_DIR or ~/.claude, projects/*/*.jsonl,
/// their first "cwd") and Codex's ($CODEX_HOME or ~/.codex, sessions/**/*.jsonl, its session_meta's cwd). Kept ten
/// minutes; the newest 400 files read, each from its start only. The server's sessionFolders().
fn session_folders() -> Vec<String> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let cache = FOLDERS.get_or_init(|| Mutex::new((0, vec![])));
    if let Ok(c) = cache.lock() {
        if c.0 > 0 && now - c.0 < 600 {
            return c.1.clone();
        }
    }
    let mut files: Vec<(std::path::PathBuf, std::time::SystemTime)> = vec![];
    let mut walk = |root: std::path::PathBuf, depth: usize, ok: &dyn Fn(&str) -> bool| {
        let mut stack = vec![(root, depth)];
        while let Some((dir, d)) = stack.pop() {
            for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let p = e.path();
                if p.is_dir() {
                    if d > 0 {
                        stack.push((p, d - 1));
                    }
                } else if ok(&e.file_name().to_string_lossy()) {
                    let t = e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
                    files.push((p, t));
                }
            }
        }
    };
    let env_or = |k: &str, d: &str| std::env::var(k).map(std::path::PathBuf::from).unwrap_or_else(|_| home().join(d));
    walk(home().join("Library/Application Support/Claude/claude-code-sessions"), 3, &|n| n.starts_with("local_") && n.ends_with(".json"));
    walk(env_or("CLAUDE_CONFIG_DIR", ".claude").join("projects"), 1, &|n| n.ends_with(".jsonl"));
    walk(env_or("CODEX_HOME", ".codex").join("sessions"), 4, &|n| n.ends_with(".jsonl"));
    files.sort_by(|a, b| b.1.cmp(&a.1));
    let cwd = re(r#""cwd":\s*"([^"\\]+)""#);
    let mut dirs: Vec<String> = vec![];
    for (f, _) in files.into_iter().take(400) {
        let found: Vec<String> = if f.extension().is_some_and(|x| x == "json") {
            let j: Value = std::fs::read_to_string(&f).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
            ["originCwd", "cwd"].iter().filter_map(|k| j[*k].as_str().map(String::from)).collect()
        } else {
            use std::io::Read;
            let mut buf = vec![0u8; 65536];
            let n = std::fs::File::open(&f).and_then(|mut h| h.read(&mut buf)).unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]).to_string();
            cwd.captures(&head).map(|c| vec![c[1].to_string()]).unwrap_or_default()
        };
        for d in found {
            if d.starts_with('/') && !dirs.contains(&d) {
                dirs.push(d);
            }
        }
    }
    if let Ok(mut c) = cache.lock() {
        *c = (now, dirs.clone());
    }
    dirs
}

/// A checkout of the repo here (Settings' folder first, then where you've worked), whose remote is the repo: its main
/// folder (worktrees share its git data) and the remote's name. The server's localCheckout().
fn local_checkout(repo: &str, folder: Option<&str>) -> Option<(String, String)> {
    let parts: Vec<&str> = repo.split('/').collect();
    let (host, path) = if parts[0].contains('.') && parts.len() > 2 { (parts[0].to_string(), parts[1..].join("/")) } else { ("github.com".to_string(), repo.to_string()) };
    let url = Regex::new(&format!(r"(?i){}[:/]{}(\.git)?/?$", regex::escape(&host), regex::escape(&path))).ok()?;
    for dir in folder.map(String::from).into_iter().chain(session_folders()) {
        let Ok(remotes) = git(&dir, &["remote", "-v"]) else { continue };
        let hit = remotes.lines().find_map(|l| {
            let mut w = l.split_whitespace();
            let (name, u) = (w.next()?, w.next()?);
            url.is_match(u).then(|| name.to_string())
        });
        if let Some(remote) = hit {
            let common = git(&dir, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()?;
            let main = common.trim().trim_end_matches("/.git").to_string();
            return Some((main, remote));
        }
    }
    None
}

pub struct Worktree {
    dir: String,
    main: String,
}
impl Worktree {
    fn done(&self) {
        if git(&self.main, &["worktree", "remove", "--force", &self.dir]).is_err() {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}
/// The repo at the PR's base commit (its rules as they were before the PR), as a detached worktree of your checkout in a
/// folder of its own: your branch and files untouched. The commit fetched first when the checkout hasn't it. The
/// server's reviewWorktree().
fn review_worktree(l: &Local, at: Option<String>) -> Option<Worktree> {
    if !re(r"^[\w.-]+(/[\w.-]+)+$").is_match(&l.repo) || !re(r"^[0-9a-f]{40}$").is_match(&l.sha) || l.folder.as_deref().is_some_and(|f| !f.starts_with('/')) {
        return None;
    }
    let (main, remote) = local_checkout(&l.repo, l.folder.as_deref())?;
    let commit = format!("{}^{{commit}}", l.sha);
    if git(&main, &["cat-file", "-e", &commit]).is_err() {
        git(&main, &["fetch", "--quiet", "--no-tags", &remote, &l.sha]).ok()?;
    }
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = at.unwrap_or_else(|| std::env::temp_dir().join(format!("lgtm-review-{}-{nonce}", std::process::id())).to_string_lossy().to_string());
    let _ = git(&main, &["worktree", "prune"]); // a copy of it removed before: its old record goes first
    // No hooks: a repo's own (a relative core.hooksPath, as husky sets) would run from the checked-out tree.
    git(&main, &["-c", "core.hooksPath=/dev/null", "-c", "core.symlinks=false", "worktree", "add", "--detach", "--quiet", &dir, &l.sha]).ok()?; // no symlinks (each a file holding its target): one could lead an agent's reads out of the copy
    Some(Worktree { dir, main })
}

fn new_uuid() -> String {
    let mut b = [0u8; 16];
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0) ^ ((std::process::id() as u128) << 64);
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        use std::io::Read;
        let _ = f.read_exact(&mut b);
    } else {
        b = n.to_le_bytes();
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

#[derive(Deserialize)]
pub struct Session {
    agent: String,
    id: String,
    dir: Option<String>,
    repo: Option<String>,
    sha: Option<String>,
}
/// A kept agent-review session, resumed where it ran (Claude's in the Claude desktop app, else Terminal): its copy of the repo made again there first (same
/// path and commit; not removed after, it's yours to explore), else your home folder. The server's openAgentSession().
#[tauri::command]
pub async fn agent_session(session: Session, folder: Option<String>) -> Result<(), String> {
    let s = session;
    let p = provider(&s.agent).ok_or("Bad session")?;
    if !re(r"^[\w:-]{8,80}$").is_match(&s.id) {
        return Err("Bad session".into());
    }
    let mut at = home().to_string_lossy().to_string();
    if let Some(dir) = s.dir {
        if !re(r"^/[\w./-]+/lgtm-review-[\w-]+$").is_match(&dir) {
            return Err("Bad session".into());
        }
        if !std::path::Path::new(&dir).exists() {
            let l = Local { repo: s.repo.unwrap_or_default(), sha: s.sha.unwrap_or_default(), folder, input: String::new() };
            let repo = l.repo.clone();
            review_worktree(&l, Some(dir.clone())).ok_or(format!("No checkout of {repo} here to open it in"))?;
        }
        at = dir;
    }
    // Claude's: in the Claude desktop app, which imports a CLI session from its claude://resume link (where it ran: the
    // copy made again above). Codex's, or with no desktop app: Terminal.
    if let Some(link) = p.app_resume.and_then(|f| f(&s.id)) {
        if run("open", &[&link], None, std::time::Duration::from_secs(15)).ok {
            return Ok(());
        }
    }
    if p.resume.is_empty() {
        return Err("Couldn't open it in T3 Code".into());
    }
    // A .command file Terminal opens and runs: no permission to script Terminal needed.
    let file = std::env::temp_dir().join(format!("lgtm-session-{}.command", s.id));
    std::fs::write(&file, format!("#!/bin/zsh -l\ncd '{at}' && {} {}\n", p.resume, s.id)).map_err(|e| e.to_string())?;
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    let path = file.to_string_lossy().to_string();
    let out = run("open", &["-a", "Terminal", &path], None, std::time::Duration::from_secs(15));
    if out.ok { Ok(()) } else { Err(last_line(&out.stderr)) }
}

/// Each coding agent's CLI (app/src/agents.ts AGENTS), as the server's AGENT_CLIS: its binary, how it runs a prompt,
/// its models (when its CLI lists them), its lgtm-review skill (app/<id>-skill.md) and where it goes, whether its
/// lgtm-links mod is on, how a kept session resumes (in its app, else Terminal), and archiving one. A new agent: an
/// entry here and there.
pub struct Provider {
    pub id: &'static str,
    bin: &'static str,
    text: TextFn,
    models: Option<fn() -> Value>,
    skill: &'static str,
    skills: fn() -> std::path::PathBuf,
    mod_on: Option<fn() -> Option<String>>, // its lgtm-links: its version ("" when it doesn't say), None when not installed
    app_resume: Option<fn(&str) -> Option<String>>,
    resume: &'static str,
    archive: Option<fn(&str, bool) -> Result<(), String>>,
    auth: fn() -> Value, // {ok, plan?}: signed in, and on what
    latest: Option<fn() -> Option<String>>, // its newest release
    update: Option<&'static [&'static str]>, // its own update command
}
/// (input, model, effort, cwd, on_text, read, keep, session_id, tokens): agent_text's.
type TextFn = fn(&str, Option<String>, Option<String>, Option<String>, &tauri::ipc::Channel<String>, &mut Vec<String>, bool, &mut Option<String>, &mut u64) -> Result<String, String>;
static PROVIDERS: [Provider; 8] = [
    Provider {
        id: "claude",
        bin: "claude",
        text: claude_text,
        models: None,
        skill: include_str!(concat!(env!("OUT_DIR"), "/claude-skill.md")),
        skills: || home().join(".claude").join("skills"),
        mod_on: Some(claude_mod_on),
        // The Claude desktop app imports a CLI session from its claude://resume link.
        app_resume: Some(|id| re(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").is_match(id).then(|| format!("claude://resume?session={id}"))),
        resume: "claude --resume",
        archive: None,
        auth: claude_auth,
        latest: Some(|| npm_latest("@anthropic-ai/claude-code")),
        update: Some(&["claude", "update"]),
    },
    Provider {
        id: "codex",
        bin: "codex",
        text: |input, model, effort, cwd, _on_text, read, keep, session_id, tokens| codex_text(input, model, effort, cwd, read, keep, session_id, tokens),
        models: Some(codex_models),
        skill: include_str!(concat!(env!("OUT_DIR"), "/codex-skill.md")),
        skills: || codex_home().join("skills"),
        mod_on: Some(codex_mod_on),
        app_resume: None,
        resume: "codex resume",
        archive: Some(codex_archive),
        auth: codex_auth,
        latest: Some(|| npm_latest("@openai/codex")),
        update: Some(&["codex", "update"]), // through how it was installed (Homebrew, npm)
    },
    Provider {
        id: "antigravity",
        bin: "agy",
        text: antigravity_text,
        models: Some(antigravity_models),
        skill: include_str!(concat!(env!("OUT_DIR"), "/antigravity-skill.md")),
        skills: || home().join(".gemini").join("config").join("skills"), // read by its app and its CLI
        mod_on: None,
        app_resume: None,
        resume: "agy --conversation",
        archive: None,
        auth: || {
            // Signed in: its usage answers (`agy usage`, no model call).
            let o = run("agy", &["usage", "--json"], None, std::time::Duration::from_secs(15));
            json!({ "ok": o.ok && serde_json::from_str::<Value>(&o.stdout).is_ok_and(|d| d["status"] == "SUCCESS") })
        },
        latest: None, // no release feed to compare with
        update: None,
    },
    Provider {
        id: "opencode",
        bin: "opencode",
        text: opencode_text,
        models: Some(opencode_models),
        skill: "",
        skills: || home().join(".config").join("opencode").join("skills"),
        mod_on: None,
        app_resume: None,
        resume: "opencode -s",
        archive: None,
        // Signed in to a provider (`opencode auth list`); its free models need none.
        auth: || {
            let o = run("opencode", &["auth", "list", "--format", "json"], None, std::time::Duration::from_secs(15));
            let names: Vec<String> = serde_json::from_str::<Value>(&o.stdout).ok().and_then(|d| d.as_array().cloned()).unwrap_or_default().iter().filter_map(|p| p["name"].as_str().map(String::from)).collect();
            if o.ok { json!({ "ok": true, "plan": if names.is_empty() { "Free models".to_string() } else { names.join(", ") } }) } else { json!({ "ok": false }) }
        },
        latest: Some(|| npm_latest("@opencode/cli")),
        update: Some(&["opencode", "upgrade"]),
    },
    Provider {
        id: "grok",
        bin: "grok",
        text: grok_text,
        models: Some(grok_models),
        skill: "",
        skills: || home().join(".grok").join("skills"),
        mod_on: None,
        app_resume: None,
        resume: "GROK_SANDBOX=minimal grok -r", // where its sessions are kept depends on the sandbox
        archive: None,
        // Signed in (`grok whoami`), and its plan when its usage answers (`grok usage`, at times a 503).
        auth: || {
            let who = run("grok", &["whoami", "--format", "json"], None, std::time::Duration::from_secs(15));
            if !serde_json::from_str::<Value>(&who.stdout).is_ok_and(|d| d["isAuthenticated"] == true) {
                return json!({ "ok": false });
            }
            let u = run("grok", &["usage", "--json"], None, std::time::Duration::from_secs(15));
            json!({ "ok": true, "plan": serde_json::from_str::<Value>(&u.stdout).ok().and_then(|d| d["plan"].as_str().map(|p| format!("Grok {p}"))) })
        },
        // Its newest release from xAI's feed (as its Homebrew cask checks); updated by Homebrew, not by itself.
        latest: Some(|| {
            let o = run("curl", &["-fsS", "--max-time", "4", "https://x.ai/cli/unified/latest"], None, std::time::Duration::from_secs(6));
            Some(o.stdout.trim().to_string()).filter(|v| re(r"^\d+\.\d+\.\d+$").is_match(v))
        }),
        update: Some(&["brew", "upgrade", "--cask", "grok-build"]),
    },
    Provider {
        id: "kiro",
        bin: "kiro-cli",
        text: kiro_text,
        models: Some(kiro_models),
        skill: "",
        skills: || home().join(".kiro").join("skills"),
        mod_on: None,
        app_resume: None,
        resume: "kiro-cli chat --resume-id", // from the folder it ran in
        archive: None,
        // Signed in (`kiro-cli whoami`, no model call), with what it signed in with.
        auth: || {
            let o = run("kiro-cli", &["whoami", "--format", "json"], None, std::time::Duration::from_secs(15));
            match serde_json::from_str::<Value>(&o.stdout).ok().filter(|w| w["accountType"].is_string()) {
                Some(w) => json!({ "ok": true, "plan": w["provider"].as_str().map(|p| format!("Kiro · {p} sign-in")) }),
                None => json!({ "ok": false }),
            }
        },
        // Its newest release, as its own check says; updated by Homebrew, as installed.
        latest: Some(|| {
            let o = run("kiro-cli", &["update", "--check"], None, std::time::Duration::from_secs(20));
            let mut v: Vec<Vec<u64>> = re(r"\d+\.\d+\.\d+").find_iter(&o.stdout).map(|m| m.as_str().split('.').filter_map(|n| n.parse().ok()).collect()).collect();
            v.sort();
            v.pop().map(|n| n.iter().map(|x| x.to_string()).collect::<Vec<_>>().join("."))
        }),
        update: Some(&["brew", "upgrade", "--cask", "kiro-cli"]),
    },
    Provider {
        id: "hermes",
        bin: "hermes",
        text: hermes_text,
        models: None,
        skill: "",
        skills: || home().join(".hermes").join("skills"),
        mod_on: None,
        app_resume: None,
        resume: "hermes chat --resume",
        archive: None,
        // Set up: a provider and model in its config (no model call); they're its "plan".
        auth: || {
            let get = |k: &str| {
                let o = run("hermes", &["config", "get", k], None, std::time::Duration::from_secs(15));
                Some(o.stdout.lines().next().unwrap_or("").trim().to_string()).filter(|v| o.ok && !v.is_empty() && !v.to_lowercase().contains("not set"))
            };
            match get("model.provider") {
                Some(p) => {
                    let plan = [Some(p), get("model.default")].into_iter().flatten().collect::<Vec<_>>().join(" · ");
                    json!({ "ok": true, "plan": plan })
                }
                None => json!({ "ok": false }),
            }
        },
        // Its newest release (GitHub's, as `hermes update` takes it).
        latest: Some(|| {
            let o = run("curl", &["-fsS", "--max-time", "4", "https://api.github.com/repos/NousResearch/hermes-agent/releases/latest"], None, std::time::Duration::from_secs(6));
            serde_json::from_str::<Value>(&o.stdout).ok()?["tag_name"].as_str().map(|t| t.trim_start_matches('v').to_string())
        }),
        update: Some(&["hermes", "update"]),
    },
    Provider {
        id: "t3",
        bin: "t3",
        text: t3_text,
        models: Some(t3_models),
        skill: "", // its threads run Claude Code or Codex: theirs
        skills: || home().join(".t3"),
        mod_on: None,
        // Its thread, in its app (its local environment's id, then the thread's).
        app_resume: Some(|id| std::fs::read_to_string(t3_home().join("userdata").join("environment-id")).ok().map(|env| format!("t3code://threads/{}/{}", env.trim(), id.replace(':', "%3A")))),
        resume: "",
        archive: None,
        // Ready: its app's server answers (`t3 thread list`).
        auth: || json!({ "ok": run("t3", &["thread", "list", "--json"], None, std::time::Duration::from_secs(15)).ok }),
        latest: None,
        update: None,
    },
];
fn t3_home() -> std::path::PathBuf {
    std::env::var_os("T3CODE_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| home().join(".t3"))
}
const T3_EFFORTS: [&str; 6] = ["low", "medium", "high", "xhigh", "max", "ultrathink"];
/// The same through T3 Code (`t3 thread start`, its app's server running), as the server's t3Text(): no read-only mode
/// there (Settings warns of it); it runs in an empty folder, a T3 Code project of LGTM's, never given a copy of the repo.
fn t3_text(input: &str, model: Option<String>, effort: Option<String>, _cwd: Option<String>, _on_text: &tauri::ipc::Channel<String>, _read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    let pick = model.as_deref().map(|m| re(r"^(claudeAgent|codex)/([\w.\[\]-]{1,80})$").captures(m).map(|c| (c[1].to_string(), c[2].to_string())));
    if matches!(pick, Some(None)) || effort.as_deref().is_some_and(|e| !T3_EFFORTS.contains(&e)) {
        return Err("Bad request for T3 Code".into());
    }
    let dir = crate::config::dir().join("t3-project");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dir = dir.to_string_lossy().to_string();
    let _ = run("t3", &["project", "add", &dir, "--title", "LGTM"], None, std::time::Duration::from_secs(30)); // after the first time: already there
    let mut args: Vec<String> = ["thread", "start", &dir, "-", "--wait", "--json", "--generate-title"].iter().map(|s| s.to_string()).collect();
    if let Some(Some((p, m))) = &pick {
        args.extend(["--provider".into(), p.clone(), "--model".into(), m.clone()]);
        if let Some(e) = &effort {
            args.extend(["--option".into(), format!("{}={e}", if p == "codex" { "reasoningEffort" } else { "effort" })]);
        }
    }
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    let o = run("t3", &argv, Some(input), std::time::Duration::from_secs(600));
    *tokens = 0; // T3 Code doesn't say
    if o.missing {
        return Err("T3 Code's CLI isn't installed (npm install -g t3), or not on the PATH".into());
    }
    let r: Value = o.stdout.trim().lines().last().and_then(|l| serde_json::from_str(l).ok()).unwrap_or(Value::Null);
    if keep {
        *session_id = r["threadId"].as_str().map(String::from);
    }
    if !o.ok || r.is_null() || r["status"] == "failed" || r["error"].as_str().is_some_and(|e| !e.is_empty()) {
        if o.stderr.contains("waiting for an answer") {
            return Err("Its T3 Code thread is waiting for an answer: open it in T3 Code".into());
        }
        return Err(r["error"].as_str().filter(|e| !e.is_empty()).map(String::from).unwrap_or_else(|| last_line(&o.stderr)));
    }
    Ok(r["reply"].as_str().unwrap_or("").trim().to_string())
}
/// The models T3 Code offers, as its providers last listed them (~/.t3/caches), as the server's t3Models().
fn t3_models() -> Value {
    let mut all = vec![];
    for p in ["claudeAgent", "codex"] {
        let Some(d) = std::fs::read_to_string(t3_home().join("caches").join(format!("{p}.json"))).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
        if d["enabled"] != true {
            continue;
        }
        for m in d["models"].as_array().into_iter().flatten() {
            let Some(slug) = m["slug"].as_str() else { continue };
            let efforts: Vec<Value> = m["capabilities"]["optionDescriptors"].as_array().into_iter().flatten().find(|o| o["id"] == "effort" || o["id"] == "reasoningEffort").and_then(|o| o["options"].as_array()).into_iter().flatten().filter_map(|o| o["id"].as_str()).filter(|e| T3_EFFORTS.contains(e)).map(|e| json!(e)).collect();
            all.push(json!({ "id": format!("{p}/{slug}"), "name": m["name"].as_str().unwrap_or(slug), "efforts": efforts }));
        }
    }
    if all.is_empty() { Value::Null } else { Value::Array(all) }
}
fn provider(id: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|p| p.id == id)
}
/// A CLI's newest release, as T3 Code finds it: its npm package's latest tag (None: no answer in 4 seconds).
fn npm_latest(pkg: &str) -> Option<String> {
    let url = format!("https://registry.npmjs.org/{}/latest", pkg.replace('/', "%2F"));
    let o = run("curl", &["-fsS", "--max-time", "4", &url], None, std::time::Duration::from_secs(6));
    serde_json::from_str::<Value>(&o.stdout).ok()?["version"].as_str().map(String::from)
}
/// An agent's CLI updated by its own update command (Settings → Coding agents → Update); as the server's /agent-update.
#[tauri::command]
pub async fn agent_update(agent: String) -> Result<Value, String> {
    let cmd = provider(&agent).and_then(|p| p.update).ok_or("It can't be updated from here")?;
    let o = run(cmd[0], &cmd[1..], None, std::time::Duration::from_secs(300));
    if o.ok { Ok(json!({})) } else { Err(last_line(if o.stderr.trim().is_empty() { &o.stdout } else { &o.stderr })) }
}
/// Installs a CLI lgtm works through (Settings, the Welcome dialog, the sign-in page): each one's own install command,
/// fixed here (the page names the tool, never the command). The server's /cli-install.
#[tauri::command]
pub async fn cli_install(tool: String) -> Result<(), String> {
    let cmd: &[&str] = match tool.as_str() {
        "gh" => &["brew", "install", "gh"],
        "glab" => &["brew", "install", "glab"],
        "slackcli" => &["brew", "install", "shaharia-lab/tap/slackcli"],
        "acli" => &["brew", "install", "atlassian/homebrew-acli/acli"],
        "claude" => &["/bin/bash", "-c", "curl -fsSL https://claude.ai/install.sh | bash"],
        "codex" => &["brew", "install", "codex"],
        "antigravity" => &["brew", "install", "--cask", "antigravity-cli"],
        "opencode" => &["brew", "install", "opencode"],
        "grok" => &["brew", "install", "--cask", "grok-build"],
        "kiro" => &["brew", "install", "--cask", "kiro-cli"],
        "hermes" => &["/bin/bash", "-c", "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash"],
        "t3" => &["npm", "install", "-g", "t3"],
        // The agents' lgtm-links (agents.ts AGENTS[a].mod: install, update; a test holds them equal).
        "lgtm-links:claude" => &["/bin/bash", "-c", "claude plugin install lgtm-links --marketplace bukuwarung/lgtm"],
        "lgtm-links:claude:update" => &["/bin/bash", "-c", "claude plugin update lgtm-links@lgtm"],
        "lgtm-links:codex" => &["/bin/bash", "-c", "codex plugin marketplace add bukuwarung/lgtm && codex plugin add lgtm-links@lgtm"],
        "lgtm-links:codex:update" => &["/bin/bash", "-c", "codex plugin marketplace upgrade lgtm && codex plugin add lgtm-links@lgtm"],
        _ => return Err("Bad request: no such tool".into()),
    };
    // Shown whenever they're not signed in (an installed CLI looks the same from here): say so rather than reinstall.
    if matches!(tool.as_str(), "gh" | "glab") && run(&tool, &["--version"], None, SECONDS_30).ok {
        return Err(format!("{tool} is installed already: sign in with the command shown"));
    }
    let o = run(cmd[0], &cmd[1..], None, std::time::Duration::from_secs(900));
    if o.missing {
        return Err(if cmd[0] == "brew" { "Homebrew isn't installed: get it at brew.sh, then try again".into() } else { format!("{} isn't installed", cmd[0]) });
    }
    if o.ok { Ok(()) } else { Err(last_line(&plain(if o.stderr.trim().is_empty() { &o.stdout } else { &o.stderr }))) }
}
/// Signs a CLI in from Settings or the Welcome dialog, where its sign-in happens in the browser (Slack's, Jira's): each
/// one's own command, fixed here; it waits for you there. The server's /cli-login.
#[tauri::command]
pub async fn cli_login(tool: String) -> Result<(), String> {
    let cmd: &[&str] = match tool.as_str() {
        "slackcli" => &["slackcli", "auth", "login-auto"],
        "acli" => &["acli", "jira", "auth", "login", "--web"],
        _ => return Err("Bad request: no such tool".into()),
    };
    let o = run(cmd[0], &cmd[1..], None, std::time::Duration::from_secs(360));
    if o.missing {
        return Err(format!("{} isn't installed", cmd[0]));
    }
    if o.ok { Ok(()) } else { Err(last_line(&plain(if o.stderr.trim().is_empty() { &o.stdout } else { &o.stderr }))) }
}
/// macOS's icon style (System Settings → Appearance → Icon & widget style: "ClearDark", "TintedAutomatic"…; "" for
/// Default) and whether macOS is in dark mode: the Dock badge's preview draws LGTM's icon as the Dock does.
#[tauri::command]
pub fn icon_style() -> (String, bool) {
    let read = |k: &str| std::process::Command::new("defaults").args(["read", "-g", k]).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    (read("AppleIconAppearanceTheme"), read("AppleInterfaceStyle") == "Dark")
}
/// The folders lgtm looks for CLIs in (its PATH), your home folder as ~: Copy Diagnostics' "PATH" line.
#[tauri::command]
pub fn search_path() -> String {
    let (p, h) = (std::env::var("PATH").unwrap_or_default(), std::env::var("HOME").unwrap_or_default());
    if h.is_empty() { p } else { p.replace(&h, "~") }
}
fn cap(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}
/// Signed in, and its plan (`claude auth status`); as the server's AGENT_CLIS.claude.auth.
fn claude_auth() -> Value {
    let o = run("claude", &["auth", "status", "--json"], None, std::time::Duration::from_secs(15));
    let d: Value = serde_json::from_str(&o.stdout).unwrap_or(Value::Null);
    let on = o.ok && d["loggedIn"] == true;
    let plan = match (d["authMethod"].as_str(), d["subscriptionType"].as_str()) {
        (Some("claude.ai"), Some(t)) => Some(format!("Claude {}", cap(t))),
        _ if on => Some("API key".into()),
        _ => None,
    };
    json!({ "ok": on, "plan": plan })
}
/// Signed in (`codex login status`), and its ChatGPT plan: only that claim of the sign-in's ID token is read.
fn codex_auth() -> Value {
    let o = run("codex", &["login", "status"], None, std::time::Duration::from_secs(15));
    if !o.ok {
        return json!({ "ok": false });
    }
    if o.stdout.to_lowercase().contains("api key") {
        return json!({ "ok": true, "plan": "API key" });
    }
    let d: Value = std::fs::read_to_string(codex_home().join("auth.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let claims = d["tokens"]["id_token"].as_str().and_then(|t| t.split('.').nth(1)).and_then(base64url).and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or(Value::Null);
    json!({ "ok": true, "plan": claims["https://api.openai.com/auth"]["chatgpt_plan_type"].as_str().map(|p| format!("ChatGPT {}", cap(p))) })
}
fn base64url(s: &str) -> Option<Vec<u8>> {
    let mut out = vec![];
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.bytes().take_while(|&c| c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}
#[test]
fn base64url_decodes() {
    assert_eq!(base64url("eyJhIjoxfQ").unwrap(), br#"{"a":1}"#);
}
fn codex_home() -> std::path::PathBuf {
    std::env::var_os("CODEX_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| home().join(".codex"))
}

/// How much of its plan's limits each agent has used, and when each resets, as the server's agentUsage():
/// [{ mins, used (%), resetsAt (ms) }], mins 0 for a plan's own period; null, unknown. Claude Code's from its last run
/// (it says only as it runs: none until one has); Codex's from its app server, Grok's from `grok usage`: neither calls a
/// model.
static CLAUDE_LIMITS: Mutex<Option<Value>> = Mutex::new(None);
#[tauri::command]
pub async fn agent_usage(agent: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || match agent.as_str() {
        "claude" => CLAUDE_LIMITS.lock().unwrap().as_ref().and_then(|w| w.as_object()).map_or(Value::Null, |w| {
            Value::Array(w.iter().map(|(k, w)| json!({ "mins": match k.as_str() { "five_hour" => 300, "seven_day" => 10080, _ => 0 }, "used": (w["utilization"].as_f64().unwrap_or(0.0) * 100.0).round(), "resetsAt": w["resetsAt"].as_i64().unwrap_or(0) * 1000 })).collect())
        }),
        "grok" => {
            let get = || serde_json::from_str::<Value>(&run("grok", &["usage", "--json"], None, std::time::Duration::from_secs(15)).stdout).unwrap_or(Value::Null);
            let u = Some(get()).filter(|u| u["status"] == "ok").unwrap_or_else(get); // again after one of its 503s
            match (u["status"] == "ok", u["resetsAt"].as_str().and_then(|t| chrono_ms(t))) {
                (true, Some(at)) => json!([{ "mins": 0, "used": u["usedPercent"].as_f64().unwrap_or(0.0).round(), "resetsAt": at }]),
                _ => Value::Null,
            }
        }
        "codex" => codex_limits().unwrap_or(Value::Null),
        _ => Value::Null,
    })
    .await
    .map_err(|e| e.to_string())
}
// A UTC RFC 3339 time ("2027-01-11T07:48:43Z") in ms: days from the civil date (Howard Hinnant's), then the time.
fn chrono_ms(t: &str) -> Option<i64> {
    let c = re(r"^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)").captures(t)?;
    let n: Vec<i64> = (1..=6).map(|k| c[k].parse().unwrap_or(0)).collect();
    let (y, m) = if n[1] <= 2 { (n[0] - 1, n[1] + 9) } else { (n[0], n[1] - 3) };
    let era = y.div_euclid(400);
    let doe = y - era * 400;
    let days = era * 146097 + doe * 365 + doe / 4 - doe / 100 + (153 * m + 2) / 5 + n[2] - 1 - 719468;
    Some(((days * 24 + n[3]) * 60 + n[4]) * 60_000 + n[5] * 1000)
}
// Codex's app server, asked for its rate limits; its stdin kept open until it answers (closed, it quits first).
fn codex_limits() -> Option<Value> {
    use std::io::{BufRead, Write};
    let mut child = std::process::Command::new("codex").arg("app-server").stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    let _ = stdin.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"lgtm\",\"version\":\"1\"}}}\n{\"jsonrpc\":\"2.0\",\"method\":\"initialized\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"account/rateLimits/read\"}\n");
    let stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(m) = serde_json::from_str::<Value>(&line) {
                if m["id"] == 2 {
                    let _ = tx.send(m["result"]["rateLimits"].clone());
                    return;
                }
            }
        }
    });
    let r = rx.recv_timeout(std::time::Duration::from_secs(15)).ok();
    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();
    let r = r?;
    Some(Value::Array(
        [&r["primary"], &r["secondary"]].into_iter().filter(|w| w.is_object()).map(|w| json!({ "mins": w["windowDurationMins"].as_i64().unwrap_or(0), "used": w["usedPercent"].as_f64().unwrap_or(0.0).round(), "resetsAt": w["resetsAt"].as_i64().unwrap_or(0) * 1000 })).collect(),
    ))
}
/// The coding agents' CLIs installed (Settings → Coding agents): each one's --version, or null. The server's detectAgents().
#[tauri::command]
pub async fn agents() -> Result<Value, String> {
    let version = |bin: &str| {
        let o = run(bin, &["--version"], None, std::time::Duration::from_secs(15));
        let v = o.stdout.lines().next().unwrap_or("").trim().trim_start_matches("codex-cli ").trim_start_matches("t3 v").trim_start_matches("opencode v").trim_start_matches("grok ").trim_start_matches("Hermes Agent v").trim_start_matches("kiro-cli ").split(" (").next().unwrap_or("").to_string();
        if o.ok && !v.is_empty() { Value::String(v) } else { Value::Null }
    };
    let all: Vec<Value> = PROVIDERS.iter().map(|p| {
        let ver = version(p.bin);
        let found = !ver.is_null();
        let latest = p.latest.filter(|_| found).and_then(|f| f());
        let mut v = json!({ "id": p.id, "version": ver, "auth": if found { (p.auth)() } else { Value::Null }, "latest": latest });
        if let Some(m) = p.models {
            v["models"] = if found { m() } else { Value::Null };
        }
        v
    }).collect();
    Ok(Value::Array(all))
}

const CODEX_EFFORTS: [&str; 7] = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
/// Codex's models as its CLI last fetched them (~/.codex/models_cache.json): the ones it lists, each with the efforts it
/// takes; null without the cache. The server's codexModels().
fn codex_models() -> Value {
    let Some(cache) = std::fs::read_to_string(codex_home().join("models_cache.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return Value::Null };
    let models = cache["models"].as_array().cloned().unwrap_or_default();
    Value::Array(
        models
            .iter()
            .filter(|m| m["visibility"] == "list" && m["slug"].is_string())
            .map(|m| {
                let efforts: Vec<Value> = m["supported_reasoning_levels"].as_array().into_iter().flatten().filter_map(|e| e["effort"].as_str()).filter(|e| CODEX_EFFORTS.contains(e)).map(|e| json!(e)).collect();
                json!({ "id": m["slug"], "name": m["display_name"].as_str().unwrap_or(m["slug"].as_str().unwrap_or("")), "efforts": efforts })
            })
            .collect(),
    )
}

/// The same through Codex's CLI (`codex login`): its last message back. Every tool it has switched off (shell, browser,
/// computer use, apps, images, MCP servers, web search), read-only, in an empty folder: like Claude above, it only
/// reads what it's given. The server's codexText().
fn codex_text(input: &str, model: Option<String>, effort: Option<String>, cwd: Option<String>, read: &mut Vec<String>, keep: bool, session_id: &mut Option<String>, tokens: &mut u64) -> Result<String, String> {
    let model = model.filter(|m| !m.is_empty());
    let effort = effort.filter(|e| !e.is_empty());
    if model.as_deref().is_some_and(|m| !re(r"^[\w.\[\]-]{1,80}$").is_match(m)) || effort.as_deref().is_some_and(|e| !CODEX_EFFORTS.contains(&e)) {
        return Err("Bad request for Codex".into());
    }
    let dir = std::env::temp_dir().join(format!("lgtm-codex-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let out = dir.join("answer.txt");
    let (dir_s, out_s) = (dir.to_string_lossy().to_string(), out.to_string_lossy().to_string());
    let effort_c = effort.as_deref().map(|e| format!("model_reasoning_effort={e}"));
    let at = cwd.clone().unwrap_or_else(|| dir_s.clone());
    // Reading the repo's copy: its shell on, under a permission profile that reads only that copy, the system's basics
    // (:minimal) and Codex's own install (its helper runs from there), writes nothing, no network: not your home folder
    // (your GitHub token, keys). Otherwise no shell at all. The server's codexText().
    let fs = cwd.as_ref().map(|_| {
        let bin = std::env::var("PATH").unwrap_or_default().split(':').map(|d| std::path::Path::new(d).join("codex")).find(|p| p.is_file());
        let mut read = vec![":minimal".to_string(), ":workspace_roots".to_string()];
        if let Some(b) = bin {
            if let Some(d) = b.parent() {
                read.push(d.to_string_lossy().to_string());
            }
            if let Some(d) = std::fs::canonicalize(&b).ok().and_then(|r| r.parent().and_then(|p| p.parent()).map(|p| p.to_string_lossy().to_string())) {
                read.push(d);
            }
        }
        format!("permissions.lgtm_review.filesystem={{{}}}", read.iter().map(|p| format!("{}=\"read\"", serde_json::to_string(p).unwrap_or_default())).collect::<Vec<_>>().join(","))
    });
    let mut args: Vec<&str> = vec!["exec", "--skip-git-repo-check"];
    if !keep {
        args.push("--ephemeral");
    }
    match fs.as_deref() {
        Some(f) => args.extend(["-c", "default_permissions=\"lgtm_review\"", "-c", f]),
        None => args.extend(["--sandbox", "read-only"]),
    }
    args.extend(["--color", "never", "-C", &at]);
    for f in ["shell_tool", "unified_exec", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "apps", "view_image"] {
        if cwd.is_some() && (f == "shell_tool" || f == "unified_exec") {
            continue;
        }
        args.extend(["--disable", f]);
    }
    args.extend(["-c", "mcp_servers={}", "-c", "web_search=\"disabled\""]);
    if let Some(m) = model.as_deref() {
        args.extend(["-m", m]);
    }
    if let Some(e) = effort_c.as_deref() {
        args.extend(["-c", e]);
    }
    args.push("--json"); // its events: the commands it ran (what it read), its session's id, the tokens it used
    args.extend(["-o", &out_s, "-"]);
    let res = crate::cli::run_in("codex", &args, Some(input), std::time::Duration::from_secs(if cwd.is_some() { 600 } else { 300 }), cwd.as_deref());
    let text = std::fs::read_to_string(&out).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&dir);
    if res.missing {
        return Err("Codex isn't installed (brew install codex), or not on the PATH".into());
    }
    if !res.ok {
        let last = last_line(&plain(if res.stderr.trim().is_empty() { &res.stdout } else { &res.stderr }));
        if re(r"(?i)log ?in|auth|unauthori[sz]ed|401").is_match(&last) {
            return Err("Codex isn't signed in: run `codex login` in Terminal, then try again".into());
        }
        return Err(last);
    }
    // Each turn's usage: input not read from its cache, and output.
    *tokens = res.stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|e| e["type"] == "turn.completed").map(|e| {
        let u = &e["usage"];
        u["input_tokens"].as_u64().unwrap_or(0).saturating_sub(u["cached_input_tokens"].as_u64().unwrap_or(0)) + u["output_tokens"].as_u64().unwrap_or(0)
    }).sum();
    if keep {
        *session_id = res.stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find(|e| e["type"] == "thread.started").and_then(|e| e["thread_id"].as_str().map(String::from));
    }
    // Reading the repo: each command's words that are files of the repo, as what it read.
    if let Some(dir) = cwd.as_deref() {
        let split = Regex::new(r#"[\s'"|;&<>()]+"#).unwrap();
        for line in res.stdout.lines().filter(|l| l.contains("command_execution")) {
            let Ok(e) = serde_json::from_str::<Value>(line) else { continue };
            for w in split.split(e["item"]["command"].as_str().unwrap_or("")) {
                if w.is_empty() || w.starts_with('-') {
                    continue;
                }
                if let Some(f) = rel_to(dir, w) {
                    if std::path::Path::new(dir).join(&f).is_file() && !read.contains(&f) {
                        read.push(f);
                    }
                }
            }
        }
    }
    Ok(text.trim().to_string())
}

/// Settings → "Update now": Homebrew refreshes its taps and upgrades the cask, then lgtm restarts as the new version.
#[tauri::command]
pub async fn self_update(app: tauri::AppHandle) -> Result<(), String> {
    let installed = run("brew", &["list", "--cask", "lgtm"], None, SECONDS_30);
    if installed.missing {
        return Err("Homebrew isn't installed.".into());
    }
    if !installed.ok {
        return Err("This copy of LGTM wasn't installed with Homebrew: update it the way you installed it.".into());
    }
    let minutes = |m: u64| std::time::Duration::from_secs(60 * m);
    let update = run("brew", &["update", "--quiet"], None, minutes(5));
    if !update.ok {
        return Err(format!("brew update failed: {}", last_line(&plain(&update.stderr))));
    }
    let upgrade = run("brew", &["upgrade", "--cask", "lgtm"], None, minutes(10));
    if !upgrade.ok {
        return Err(format!("brew upgrade failed: {}", last_line(&plain(&upgrade.stderr))));
    }
    app.restart()
}

/// Messages for a Claude Code session, read by its skill ("check lgtm"); as the server's leaveForSession().
fn session_id_ok(id: &str) -> bool {
    re(r"^[A-Za-z0-9_-]{8,80}$").is_match(id) // as platform.ts linkSession's: a file name
}
#[tauri::command]
pub async fn agent_outbox(id: String, text: String) -> Result<Value, String> {
    if !session_id_ok(&id) || text.trim().is_empty() || text.len() > 50_000 {
        return Err("Bad message for Claude".into());
    }
    let dir = home().join(".config").join("lgtm").join("outbox");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{id}.md"));
    let before = std::fs::read_to_string(&file).unwrap_or_default();
    let stamp = std::process::Command::new("date").args(["-u", "+%Y-%m-%dT%H:%M:%SZ"]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    let sep = if before.is_empty() { "" } else { "\n\n---\n\n" };
    std::fs::write(&file, format!("{before}{sep}<!-- from lgtm, {stamp} -->\n{}\n", text.trim())).map_err(|e| e.to_string())?;
    Ok(json!({ "path": file.to_string_lossy() }))
}

/// A session archived once its PR is approved, or back (undo): an agent's whose CLI can (Provider.archive); as the
/// server's /agent-archive. Claude app sessions can't be: the app keeps them in memory and ignores its record changing.
#[tauri::command]
pub async fn archive_session(id: String, undo: bool, agent: Option<String>) -> Result<Value, String> {
    if !session_id_ok(&id) {
        return Err("Bad session id".into());
    }
    let archive = provider(agent.as_deref().unwrap_or("codex")).and_then(|p| p.archive).ok_or("Its agent can't archive it")?;
    archive(&id, undo).map(|_| json!({}))
}
fn codex_archive(id: &str, undo: bool) -> Result<(), String> {
    let r = crate::cli::run("codex", &[if undo { "unarchive" } else { "archive" }, id], None, std::time::Duration::from_secs(30));
    if r.ok { Ok(()) } else if r.missing { Err("Codex isn't installed".into()) } else { Err(r.stderr.trim().lines().last().unwrap_or("Codex couldn't").trim_start_matches("Error: ").to_string()) }
}

/// A session's title and state from the Claude app's record; as the server's claudeSession().
#[tauri::command]
pub async fn claude_session(id: String) -> Result<Value, String> {
    if !session_id_ok(&id) {
        return Err("Bad session id".into());
    }
    let read = |p: &std::path::Path| {
        let s = std::fs::read_to_string(p).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())?;
        let prior = s["priorCliSessionIds"].as_array().map_or(false, |a| a.iter().any(|x| x.as_str() == Some(&id)));
        (s["sessionId"].as_str() == Some(&id) || s["cliSessionId"].as_str() == Some(&id) || prior).then_some(s)
    };
    // Polled every few seconds: the file it was found in last time first, before looking through them all.
    let known = SESSION_FILES.lock().unwrap().iter().find(|(k, _)| *k == id).map(|(_, p)| p.clone());
    let mut hit = known.as_deref().and_then(|p| read(p));
    let mut stack = vec![(home().join("Library").join("Application Support").join("Claude").join("claude-code-sessions"), 0)];
    while hit.is_none() {
        let Some((dir, depth)) = stack.pop() else { break };
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let (p, name) = (e.path(), e.file_name().to_string_lossy().to_string());
            if p.is_dir() && depth < 3 {
                stack.push((p, depth + 1));
                continue;
            }
            if !(name.starts_with("local_") && name.ends_with(".json")) || (id.starts_with("local_") && name != format!("{id}.json")) {
                continue;
            }
            if let Some(s) = read(&p) {
                let mut files = SESSION_FILES.lock().unwrap();
                files.retain(|(k, _)| *k != id);
                files.push((id.clone(), p));
                hit = Some(s);
                break;
            }
        }
    }
    if let Some(s) = hit {
        if s["isArchived"] == json!(true) {
            return Ok(Value::Null);
        }
        let num = |k: &str| s[k].as_f64().unwrap_or(0.0);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);
        let state = if !s["interruptedAwaitingPerson"].is_null() {
            "waiting"
        } else if num("lastActivityAt") - num("lastTurnEdgeAt") > 2000.0 && now - num("lastActivityAt") < 120_000.0 {
            "working"
        } else {
            "idle"
        };
        return Ok(json!({ "id": s["sessionId"], "title": s["title"].as_str().unwrap_or(""), "state": state }));
    }
    Ok(Value::Null)
}
/// Where each polled session's record was found last time.
static SESSION_FILES: std::sync::Mutex<Vec<(String, std::path::PathBuf)>> = std::sync::Mutex::new(Vec::new());

/// Is the lgtm-links mod (mods/lgtm-links in the repo) installed in Claude Code? Its record of installed plugins
/// (~/.claude, or CLAUDE_CONFIG_DIR) names it as lgtm-links@<marketplace>; as the server's agentMod().
/// Codex's (agent "codex"): its config.toml names lgtm-links@<marketplace> among its plugins, switched on.
#[tauri::command]
pub async fn agent_mod(agent: Option<String>) -> Value {
    let v = provider(agent.as_deref().unwrap_or("claude")).and_then(|p| p.mod_on).and_then(|f| f());
    json!({ "installed": v.is_some(), "version": v.unwrap_or_default() })
}
fn claude_mod_on() -> Option<String> {
    let dir = std::env::var("CLAUDE_CONFIG_DIR").map(std::path::PathBuf::from).unwrap_or_else(|_| home().join(".claude"));
    let d: Value = std::fs::read_to_string(dir.join("plugins").join("installed_plugins.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let (_, e) = d["plugins"].as_object()?.iter().find(|(k, _)| k.starts_with("lgtm-links@"))?;
    Some(e[0]["version"].as_str().unwrap_or_default().to_string())
}
/// Its version: the newest one in Codex's plugin cache (plugins/cache/<marketplace>/lgtm-links/<version>).
fn codex_mod_on() -> Option<String> {
    if !codex_plugin_on(&std::fs::read_to_string(codex_home().join("config.toml")).unwrap_or_default()) {
        return None;
    }
    let dirs = |p: std::path::PathBuf| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    let num = |v: &str| v.split('.').map(|n| n.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let vs = dirs(codex_home().join("plugins").join("cache")).into_iter().flat_map(|m| dirs(m.join("lgtm-links"))).filter_map(|p| p.file_name()?.to_str().map(String::from));
    Some(vs.max_by_key(|v| num(v)).unwrap_or_default())
}

/// Whether a Codex config.toml has a [plugins."lgtm-links@…"] table that isn't switched off.
fn codex_plugin_on(config: &str) -> bool {
    let mut inside = false;
    let mut found = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            if inside {
                return true;
            }
            inside = line.starts_with("[plugins.\"lgtm-links@");
            found |= inside;
        } else if inside && line.replace(' ', "") == "enabled=false" {
            return false;
        }
    }
    found
}

/// An agent's skill that sends PRs ready for review to lgtm (app/<id>-skill.md, built in by build.rs), installed for
/// the user in its skills folder (Provider.skills); as the server's agentSkill().
#[tauri::command]
pub async fn agent_skill(install: bool, agent: Option<String>) -> Result<Value, String> {
    let p = provider(agent.as_deref().unwrap_or("claude")).ok_or("No such agent")?;
    let text = p.skill;
    if text.is_empty() {
        return Ok(json!({ "installed": false, "current": true, "path": "" })); // none of its own
    }
    let path = (p.skills)().join("lgtm-review").join("SKILL.md");
    if install {
        std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        std::fs::write(&path, text).map_err(|e| e.to_string())?;
    }
    let have = std::fs::read_to_string(&path).ok();
    Ok(json!({ "installed": have.is_some(), "current": have.as_deref() == Some(text), "path": path.to_string_lossy() }))
}

/// Text onto the clipboard (Help → Copy Diagnostics comes from the menu, without the click a web page needs).
#[tauri::command]
pub async fn copy_text(text: String) -> Result<(), String> {
    use std::io::Write;
    let mut child = std::process::Command::new("/usr/bin/pbcopy").stdin(std::process::Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    child.stdin.take().ok_or("no stdin")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    child.wait().map_err(|e| e.to_string())?;
    Ok(())
}

// --- Settings export (Settings → Backup) ---

/// Saves the page's settings file to ~/Downloads as lgtm-settings-<date>.json (-2, -3… if taken). The app picks the
/// path, so the page can't write anywhere else; returns where it went.
#[tauri::command]
pub async fn export_settings(json: String, date: String) -> Result<String, String> {
    if json.len() > 20_000_000 || !re(r"^\d{4}-\d{2}-\d{2}$").is_match(&date) {
        return Err("Bad export".into());
    }
    match serde_json::from_str::<Value>(&json) {
        Ok(v) if v["lgtm"] == json!(1) => {}
        _ => return Err("Bad export".into()),
    }
    let dir = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("Downloads");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = (1..100)
        .map(|n| dir.join(if n == 1 { format!("lgtm-settings-{date}.json") } else { format!("lgtm-settings-{date}-{n}.json") }))
        .find(|p| !p.exists())
        .ok_or("Too many exports today in Downloads")?;
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_names_keep_only_video_extensions() {
        assert_eq!(video_name("clip.MOV"), "clip.MOV");
        assert_eq!(video_name("x.terminal"), "x.terminal.mp4");
        assert_eq!(video_name("noext"), "noext.mp4");
        assert!(!is_video("/tmp/x.fileloc") && is_video("/tmp/a.webm"));
    }

    #[test]
    fn slack_error_reads_the_json_line() {
        assert_eq!(slack_error("- Sending…\n{\"error\":{\"message\":\"channel_not_found\",\"hint\":\"check the ID\"}}"), "channel_not_found (check the ID)");
        assert_eq!(slack_error("plain failure"), "plain failure");
    }

    #[test]
    fn log_tail_ends_at_the_last_error() {
        let raw = "2026-10-26T01:02:03.456Z \x1b[31mstep 1\x1b[0m\r\n2026-10-26T01:02:04Z ##[error]boom\n2026-10-26T01:02:05Z cleanup";
        assert_eq!(log_tail(raw), "step 1\n##[error]boom");
    }

    #[test]
    fn patterns_keep_flags_and_junk_out() {
        assert!(re(SLACK_TARGET).is_match("U012ABC") && re(SLACK_TARGET).is_match("@isfa") && re(SLACK_TARGET).is_match(&format!("{}@{}", "a", "b.co")));
        assert!(!re(SLACK_TARGET).is_match("--dry-run") && !re(SLACK_TARGET).is_match("-x@y"));
        assert!(re(PR_REF).is_match("bukuwarung/bukuwarung-edc-app#1725") && !re(PR_REF).is_match("a/b#1;rm"));
        assert!(re(LOGIN).is_match("isfa-buku") && !re(LOGIN).is_match("../etc"));
        assert!(re(PR_REF).is_match("gitlab.com/group/sub/proj#12") && re(LOGIN).is_match("jo.e@gitlab.com") && !re(LOGIN).is_match("a@b/c"));
        assert_eq!(pr_page("gitlab.com/g/p", "7"), "gitlab.com/g/p/-/merge_requests/7");
        let hosts = glab_hosts("git_protocol: ssh\nhosts:\n    gitlab.com:\n        user: ana\n        api_host: gitlab.com\n    git.acme.io:\n        token: x\n");
        assert_eq!(hosts, vec![json!({ "host": "gitlab.com", "login": "ana", "api": "https://gitlab.com" })]);
        assert!(re(SLACK_ID).is_match("U0ABCDEF12") && !re(SLACK_ID).is_match("C123456"));
    }

    #[test]
    fn export_refuses_odd_input() {
        use tauri::async_runtime::block_on;
        assert!(block_on(export_settings("{\"lgtm\":1}".into(), "today/evil".into())).is_err());
        assert!(block_on(export_settings("{\"other\":1}".into(), "2026-10-26".into())).is_err());
        assert!(block_on(export_settings("not json".into(), "2026-10-26".into())).is_err());
    }

    #[test]
    fn pr_link_takes_only_the_link() {
        assert_eq!(pr_link("see https://github.com/o/r/pull/12#discussion_r1 thanks").as_deref(), Some("https://github.com/o/r/pull/12"));
        assert_eq!(pr_link("https://github.com/o/r/issues/12"), None);
    }

    #[test]
    fn prs_in_finds_links_and_refs_once() {
        let t = "Look at https://github.com/o/r/pull/7 (o/r#7) and acme/app#12, not o/r#7x";
        assert_eq!(prs_in(t), vec!["https://github.com/o/r/pull/7", "https://github.com/acme/app/pull/12"]);
        assert_eq!(prs_in("see https://gitlab.com/g/s/p/-/merge_requests/9#note_1"), vec!["https://gitlab.com/g/s/p/-/merge_requests/9"]);
        assert_eq!(pr_link("x https://gitlab.com/g/p/-/merge_requests/3 y").as_deref(), Some("https://gitlab.com/g/p/-/merge_requests/3"));
    }

    #[test]
    fn json_after_a_spinner_line() {
        assert_eq!(parse_json("- Searching…\n{\"people\":[]}").unwrap()["people"], json!([]));
        assert!(parse_json("").is_none());
    }
}
// Against the real CLIs and your sign-ins (read-only; Slack in dry-run): cargo test -- --ignored --nocapture
#[cfg(test)]
mod live {
    use super::*;
    use tauri::async_runtime::block_on;

    #[test]
    #[ignore]
    fn commands_against_real_clis() {
        std::env::set_var("LGTM_SLACK_DRY_RUN", "1");
        let ints = block_on(integrations());
        println!("integrations: slack ok={} jira ok={}", ints["slack"]["ok"], ints["jira"]["ok"]);
        assert_eq!(ints["slack"]["ok"], json!(true));
        let issue = block_on(jira_issue("BUKU-14650".into())).expect("jira");
        println!("jira: {} {} {}", issue["key"], issue["status"], issue["url"]);
        assert!(issue["summary"].is_string());
        let status = block_on(slack_status(Some("bukuwarung/bukuwarung-edc-app#1725".into())));
        println!("slack_status: configured={} threads={}", status["configured"], status["threads"].as_array().map(|a| a.len()).unwrap_or(0));
        assert_eq!(status["configured"], json!(true));
        let people = block_on(slack_people_get()).expect("people");
        println!("slack people mapped: {}", people["mine"].as_object().map(|m| m.len()).unwrap_or(0));
        let sent = block_on(slack_notify(vec![Recipient { login: "nobody-unmapped".into(), emails: vec![], at: None }], "test".into(), "bukuwarung/lgtm#1".into(), None)).expect("notify");
        println!("slack_notify (dry run, unmapped): {}", sent[0]["error"]);
        assert_eq!(sent[0]["ok"], json!(false));
        assert!(block_on(job_log("bad repo".into(), 1, None)).is_err());
    }
}

// A desktop notification that, once clicked, brings the window forward and opens `route` (a PR's "/owner/repo/pull/n";
// empty: just the window). Each waits for its click on a thread of its own.
// ponytail: one parked thread per notification left unclicked, until it's dismissed or lgtm quits; few a day.
#[tauri::command]
pub fn notify(app: tauri::AppHandle, title: String, body: String, sound: bool, route: String) {
    std::thread::spawn(move || {
        #[cfg(target_os = "macos")]
        {
            use mac_notification_sys::{Notification, NotificationResponse, Sound};
            use tauri::{Emitter, Manager};
            let _ = mac_notification_sys::set_application(&app.config().identifier);
            let mut n = Notification::new();
            n.title(&title).message(&body).wait_for_click(true);
            if sound {
                n.sound(Sound::Default);
            }
            if let Ok(NotificationResponse::Click) = n.send() {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
                if !route.is_empty() {
                    let _ = app.emit("open-route", route);
                }
            }
        }
    });
}

// --- Menu bar: the PRs waiting on me, and mine, a click away ---

#[derive(Deserialize)]
pub struct TrayItem {
    title: String,
    route: String, // "/owner/repo/pull/n"
    section: String, // "needs": waiting for my review; "mine": my own PRs
    note: Option<String>, // a PR of mine: where it stands (ready to merge, CI failing…)
}

/// How a menu bar menu row looks: plain, with a symbol, a heading (bold, with its symbol), or a PR under a heading.
pub enum TrayLook { Plain, Symbol(&'static str), Heading(&'static str), Pr }
/// The menu bar menu from its rows ("-" a separator), styled natively; on the main thread, where the tray lives.
fn tray_menu(rows: &[(String, String, bool, TrayLook)]) -> Result<muda::Menu, String> {
    let menu = muda::Menu::new();
    for (id, text, on, _) in rows {
        if id == "-" { menu.append(&muda::PredefinedMenuItem::separator()).map_err(|e| e.to_string())?; }
        else { menu.append(&muda::MenuItem::with_id(id.as_str(), text, *on, None)).map_err(|e| e.to_string())?; }
    }
    #[cfg(target_os = "macos")]
    {
        use objc2::rc::Retained;
        use objc2_app_kit::{NSFont, NSFontAttributeName, NSImage, NSMenu};
        use objc2_foundation::{NSAttributedString, NSDictionary, NSString};
        use muda::ContextMenu;
        // Safety: muda's menu is an NSMenu, alive while `menu` is; this runs on the main thread (with_inner_tray_icon).
        let ns: &NSMenu = unsafe { &*(menu.ns_menu() as *const NSMenu) };
        for (k, (_, text, _, look)) in rows.iter().enumerate() {
            let Some(item) = ns.itemAtIndex(k as isize) else { continue };
            let symbol = |name: &str| NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None);
            match look {
                TrayLook::Symbol(name) => item.setImage(symbol(name).as_deref()),
                TrayLook::Heading(name) => {
                    item.setImage(symbol(name).as_deref());
                    let font = NSFont::boldSystemFontOfSize(NSFont::systemFontSize());
                    let attrs: Retained<NSDictionary<NSString, objc2::runtime::AnyObject>> = unsafe { NSDictionary::from_slices(&[NSFontAttributeName], &[&*Retained::into_super(Retained::into_super(font))]) };
                    let title = unsafe { NSAttributedString::new_with_attributes(&NSString::from_str(text), &attrs) };
                    item.setAttributedTitle(Some(&title));
                }
                TrayLook::Pr => item.setIndentationLevel(1),
                TrayLook::Plain => {}
            }
        }
    }
    Ok(menu)
}

/// The menu bar item: how many PRs wait on my review beside its icon, and a menu laid out as a Mac menu bar app's:
/// Open LGTM, then the PRs waiting on my review and my own (each heading opens the list on its tab, its PRs indented
/// under it with their repo and number), then the actions, Quit last; macOS's own symbols beside them. Built on the
/// native menu (muda, as Tauri's own) so it can have those symbols, indents and bold headings; its clicks reach
/// Tauri's menu events as any menu's do. None: no menu bar item (Settings turned it off).
#[tauri::command]
pub fn set_tray(app: tauri::AppHandle, items: Option<Vec<TrayItem>>) -> Result<(), String> {
    use tauri::tray::TrayIconBuilder;
    use tauri::{Emitter, Manager};
    let Some(items) = items else {
        app.remove_tray_by_id("lgtm");
        return Ok(());
    };
    let e = |e: tauri::Error| e.to_string();
    let cut = |t: &str, n: usize| if t.chars().count() > n { t.chars().take(n - 1).collect::<String>() + "…" } else { t.to_string() };
    // "/owner/repo/pull/n" (a GitLab one: "/host/group/project/pull/n") as "repo#n"
    let short = |route: &str| {
        let p: Vec<&str> = route.trim_matches('/').split('/').collect();
        match p.as_slice() { [.., repo, "pull", n] => format!("{repo}#{n}"), _ => String::new() }
    };
    let needs: Vec<&TrayItem> = items.iter().filter(|i| i.section == "needs").collect();
    let mine: Vec<&TrayItem> = items.iter().filter(|i| i.section == "mine").collect();
    // Each row: its id, text, whether it's on, and how it looks (a symbol, a heading, a PR under one).
    let mut rows: Vec<(String, String, bool, TrayLook)> = vec![("open".into(), "Open LGTM".into(), true, TrayLook::Symbol("macwindow")), ("-".into(), String::new(), false, TrayLook::Plain)];
    rows.push(("menu:list-reviewing".into(), if needs.is_empty() { "Nothing needs your review".into() } else { format!("Needs your review ({})", needs.len()) }, true, TrayLook::Heading("eye")));
    for i in &needs {
        rows.push((format!("pr:{}", i.route), format!("{}  ·  {}", cut(&i.title, 60), short(&i.route)), true, TrayLook::Pr));
    }
    if !mine.is_empty() {
        rows.push(("-".into(), String::new(), false, TrayLook::Plain));
        rows.push(("menu:list-mine".into(), format!("Your PRs ({})", mine.len()), true, TrayLook::Heading("person")));
        for i in &mine {
            let note = i.note.as_deref().map(|n| format!(" — {n}")).unwrap_or_default();
            rows.push((format!("pr:{}", i.route), format!("{}  ·  {}{}", cut(&i.title, 50), short(&i.route), note), true, TrayLook::Pr));
        }
    }
    rows.push(("-".into(), String::new(), false, TrayLook::Plain));
    rows.push(("menu:review-mode".into(), "Start Review Mode".into(), !needs.is_empty(), TrayLook::Symbol("play")));
    rows.push(("menu:refresh".into(), "Refresh".into(), true, TrayLook::Symbol("arrow.clockwise")));
    rows.push(("menu:settings".into(), "Settings…".into(), true, TrayLook::Symbol("gearshape")));
    rows.push(("-".into(), String::new(), false, TrayLook::Plain));
    rows.push(("quit".into(), "Quit LGTM".into(), true, TrayLook::Symbol("power")));

    let title = if needs.is_empty() { None } else { Some(needs.len().to_string()) };
    if let Some(tray) = app.tray_by_id("lgtm") {
        tray.with_inner_tray_icon(move |t| tray_menu(&rows).map(|m| t.set_menu(Some(Box::new(m))))).map_err(e)??;
        tray.set_title(title).map_err(e)?;
        return Ok(());
    }
    // A template image: macOS draws it in the menu bar's own colour, light or dark, like its other items.
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")).map_err(e)?;
    let mut b = TrayIconBuilder::with_id("lgtm").icon_templated(icon).show_menu_on_left_click(true).tooltip("LGTM");
    if let Some(t) = title {
        b = b.title(t);
    }
    b.on_menu_event(|app, ev| {
        let id = ev.id().as_ref();
        if id == "quit" {
            return app.exit(0);
        }
        if !(id == "open" || id.starts_with("pr:") || id.starts_with("menu:")) {
            return; // the app's own menus come here too
        }
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        if let Some(route) = id.strip_prefix("pr:") {
            let _ = app.emit("open-route", route.to_string());
        } else if let Some(action) = id.strip_prefix("menu:") {
            let _ = app.emit("menu", action.to_string()); // as the app's own menus do
        }
    })
    .build(&app)
    .map_err(e)?
    .with_inner_tray_icon(move |t| tray_menu(&rows).map(|m| t.set_menu(Some(Box::new(m)))))
    .map_err(e)??;
    Ok(())
}

#[cfg(test)]
mod codex_plugin_tests {
    use super::codex_plugin_on;
    #[test]
    fn lgtm_links_on_unless_switched_off() {
        assert!(codex_plugin_on("model = \"x\"\n\n[plugins.\"lgtm-links@lgtm\"]\nenabled = true\n\n[mcp_servers.a]\n"));
        assert!(codex_plugin_on("[plugins.\"lgtm-links@lgtm\"]\n"));
        assert!(!codex_plugin_on("[plugins.\"lgtm-links@lgtm\"]\nenabled = false\n[plugins.\"pdf@x\"]\nenabled = true\n"));
        assert!(!codex_plugin_on("[plugins.\"pdf@x\"]\nenabled = true\n"));
    }
}

// Images and videos from a PR, opened in the Mac's own apps (Preview, the default video player) rather than the browser:
// each saved under its own name in a temp folder first.
fn media_dir() -> Result<std::path::PathBuf, String> {
    let dir = std::env::temp_dir().join("lgtm-images");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}
fn media_name(given: &str, fallback_ext: &str) -> String {
    let mut name: String = given.chars().filter(|c| c.is_alphanumeric() || "._- ".contains(*c)).take(120).collect();
    name = name.trim_start_matches('.').to_string();
    if name.is_empty() {
        name = "file".into();
    }
    if !name.contains('.') {
        name = format!("{name}.{fallback_ext}");
    }
    name
}
// A video's file name: only a video extension, as `open` hands the file to whatever app owns its extension and a
// download has no quarantine flag (x.terminal, x.fileloc would run, not play).
const VIDEO_EXTS: [&str; 4] = ["mp4", "mov", "m4v", "webm"];
fn is_video(path: &str) -> bool {
    std::path::Path::new(path).extension().and_then(|e| e.to_str()).is_some_and(|e| VIDEO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
}
fn video_name(given: &str) -> String {
    let name = media_name(given, "mp4");
    if is_video(&name) { name } else { format!("{name}.mp4") }
}
fn in_media_dir(path: &str) -> bool {
    media_dir().map(|d| std::path::Path::new(path).starts_with(&d) && !path.contains("..")).unwrap_or(false)
}

/// The bytes the page already shows (sent raw, not as JSON) saved as a temp file named by the x-name header. Back: its path.
#[tauri::command]
pub async fn save_media(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Nothing to save".into()) };
    let given = request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("");
    let path = media_dir()?.join(media_name(given, "png"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// A file the page plays from its address (a video), downloaded into the temp folder. Back: its path.
#[tauri::command]
pub async fn download_media(url: String, name: String) -> Result<String, String> {
    if !url.starts_with("https://") {
        return Err("Not a web address".into());
    }
    let path = media_dir()?.join(video_name(&name));
    let file = path.to_string_lossy().to_string();
    let got = run("curl", &["-fsSL", "--max-time", "300", "-o", &file, &url], None, std::time::Duration::from_secs(310));
    if got.ok { Ok(file) } else { Err("Couldn't download it".into()) }
}

/// Saved files opened together: in Preview (one window, in this order), or with each one's default app (no app).
#[tauri::command]
pub async fn open_media(paths: Vec<String>, app: Option<String>) -> Result<(), String> {
    if paths.is_empty() || !paths.iter().all(|p| in_media_dir(p)) || app.as_deref().is_some_and(|a| a != "Preview") {
        return Err("Not LGTM's files".into());
    }
    // With no app, each opens in its default one: videos only (see video_name).
    if app.is_none() && !paths.iter().all(|p| is_video(p)) {
        return Err("Only videos open in their own app".into());
    }
    let mut args: Vec<&str> = vec![];
    if let Some(a) = app.as_deref() {
        args.extend(["-a", a]);
    }
    args.extend(paths.iter().map(|p| p.as_str()));
    let shown = run("open", &args, None, std::time::Duration::from_secs(15));
    if shown.ok { Ok(()) } else { Err("It didn't open".into()) }
}

/// A saved image on the clipboard, as a PNG (what other apps paste): converted with sips, set through AppleScript.
#[tauri::command]
pub async fn copy_media(path: String) -> Result<(), String> {
    if !in_media_dir(&path) {
        return Err("Not LGTM's file".into());
    }
    let png = format!("{path}.clip.png");
    if !run("sips", &["-s", "format", "png", &path, "--out", &png], None, std::time::Duration::from_secs(20)).ok {
        return Err("Couldn't read the image".into());
    }
    let script = format!("set the clipboard to (read (POSIX file \"{}\") as «class PNGf»)", png.replace('"', ""));
    if run("osascript", &["-e", &script], None, std::time::Duration::from_secs(10)).ok { Ok(()) } else { Err("Couldn't copy it".into()) }
}

/// The menu bar's review actions (lib.rs: "key:<action>"), as the page has them: each one's key from your bindings
/// ("Shift+V"; none: no key shown) and whether it applies here (off a PR, greyed out).
#[derive(serde::Deserialize)]
pub struct MenuKey {
    id: String,
    key: Option<String>,
    on: bool,
}
#[tauri::command]
pub fn menu_keys(app: tauri::AppHandle, items: Vec<MenuKey>) {
    let Some(menu) = app.menu() else { return };
    let subs: Vec<_> = menu.items().unwrap_or_default().into_iter().filter_map(|k| k.as_submenu().cloned()).collect();
    for i in items {
        if let Some(item) = subs.iter().find_map(|s| s.get(i.id.as_str())).and_then(|k| k.as_menuitem().cloned()) {
            let _ = item.set_accelerator(i.key.as_deref());
            let _ = item.set_enabled(i.on);
        }
    }
}

/// macOS → Accessibility → Display, as the page can't all read it: Differentiate without colour has no CSS media
/// feature, and WebKit's for Reduce transparency isn't to be relied on. Asked at start and when the window comes back.
#[derive(serde::Serialize)]
pub struct DisplayPrefs {
    contrast: bool,
    transparency: bool,
    color: bool,
}
#[tauri::command]
pub fn display_prefs() -> DisplayPrefs {
    #[cfg(target_os = "macos")]
    {
        let w = objc2_app_kit::NSWorkspace::sharedWorkspace();
        DisplayPrefs { contrast: w.accessibilityDisplayShouldIncreaseContrast(), transparency: w.accessibilityDisplayShouldReduceTransparency(), color: w.accessibilityDisplayShouldDifferentiateWithoutColor() }
    }
    #[cfg(not(target_os = "macos"))]
    DisplayPrefs { contrast: false, transparency: false, color: false }
}
#[cfg(test)]
mod usage {
    #[test]
    fn rfc3339() {
        assert_eq!(super::chrono_ms("2027-01-11T07:48:43Z"), Some(1799653723000));
        assert_eq!(super::chrono_ms("1970-01-01T00:00:00Z"), Some(0));
    }
}
