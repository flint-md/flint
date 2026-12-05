mod ai;
mod fs_commands;

/// Starts the Tauri v2 desktop application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            fs_commands::pick_vault_folder,
            fs_commands::read_vault_tree,
            fs_commands::read_text_file,
            fs_commands::write_text_file,
            fs_commands::create_dir,
            fs_commands::delete_path,
            fs_commands::rename_path,
            ai::ai_status,
            ai::ai_models,
            ai::ai_chat,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Flint Tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn crate_compiles() {
        let version = env!("CARGO_PKG_VERSION");
        assert!(!version.is_empty());
    }
}
