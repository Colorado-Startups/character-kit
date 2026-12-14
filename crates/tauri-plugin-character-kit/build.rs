const COMMANDS: &[&str] = &[
    "secret_has",
    "secret_set",
    "secret_delete",
    "secret_clear_all",
    "secret_get",
    "approve_ready",
    "approve_answer",
    "cf_connect",
    "cf_disconnect",
    "cf_accounts",
    "cf_deploy",
    "cf_set_secrets",
    "cf_remove",
    "gh_device_start",
    "gh_device_poll",
    "gh_disconnect",
    "gh_orgs",
    "gh_create_repo",
    "oauth_loopback_start",
    "oauth_loopback_wait",
    "http_request",
    "fetch_public_https",
    "save_download",
    "state_load",
    "state_save",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
