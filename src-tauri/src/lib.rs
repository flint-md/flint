/// Starts the Tauri v2 desktop application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Flint Tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn crate_compiles() {
        // Smoke test verifying the library target compiles cleanly.
        let version = env!("CARGO_PKG_VERSION");
        assert!(!version.is_empty());
    }
}
