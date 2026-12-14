use tauri_plugin_character_kit::PluginConfig;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut config = PluginConfig::new("Sample Character", "org.coloradostartups.sample-character");
    config.writable_secrets = vec![String::from("sample-api-key")];
    config.readable_secrets = vec![String::from("sample-api-key")];
    let plugin = tauri_plugin_character_kit::init(config)
        .expect("valid sample-character plugin configuration");
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(plugin)
        .run(tauri::generate_context!())
        .expect("error while running Sample Character application");
}
