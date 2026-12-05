use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct VaultNote {
    pub name: String,
    pub content: String,
    pub path: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct VaultTree {
    pub root: String,
    pub name: String,
    pub folders: Vec<String>,
    pub notes: Vec<VaultNote>,
}

fn should_skip_dir(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

fn collect_vault_entries(
    base: &Path,
    current: &Path,
    folders: &mut Vec<String>,
    notes: &mut Vec<VaultNote>,
) -> Result<(), String> {
    let mut entries: Vec<_> = fs::read_dir(current)
        .map_err(|e| format!("Failed to read directory {}: {}", current.display(), e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read directory entry: {}", e))?;

    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();

        if path.is_dir() {
            if should_skip_dir(&file_name) {
                continue;
            }
            if let Ok(rel) = path.strip_prefix(base) {
                folders.push(rel.to_string_lossy().replace('\\', "/"));
            }
            collect_vault_entries(base, &path, folders, notes)?;
        } else if path.is_file() && file_name.ends_with(".md") {
            let content = fs::read_to_string(&path)
                .map_err(|e| format!("Failed to read file {}: {}", path.display(), e))?;
            let stem = file_name.trim_end_matches(".md").to_string();
            let rel_path = path
                .strip_prefix(base)
                .map(|rel| {
                    let s = rel.to_string_lossy().replace('\\', "/");
                    s.trim_end_matches(".md").to_string()
                })
                .unwrap_or_else(|_| stem.clone());

            notes.push(VaultNote {
                name: stem,
                content,
                path: rel_path,
            });
        }
    }

    Ok(())
}

/// Opens a native folder picker dialog and returns the selected path, if any.
#[tauri::command]
pub async fn pick_vault_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(app
            .dialog()
            .file()
            .blocking_pick_folder()
            .map(|p| p.to_string()))
    })
    .await
    .map_err(|e| format!("Folder picker task failed: {}", e))?
}

/// Reads all markdown notes and folder paths inside the given vault root directory.
#[tauri::command]
pub fn read_vault_tree(root: String) -> Result<VaultTree, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err(format!("Vault root is not a directory: {}", root));
    }

    let name = root_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| root.clone());

    let mut folders = Vec::new();
    let mut notes = Vec::new();
    collect_vault_entries(&root_path, &root_path, &mut folders, &mut notes)?;

    Ok(VaultTree {
        root,
        name,
        folders,
        notes,
    })
}

/// Reads a UTF-8 text file from disk.
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

/// Writes UTF-8 text to disk, creating parent directories if needed.
#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    let target = Path::new(&path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent dir {}: {}", parent.display(), e))?;
        }
    }
    fs::write(target, content).map_err(|e| format!("Failed to write {}: {}", path, e))
}

/// Creates a directory and any missing parent directories.
#[tauri::command]
pub fn create_dir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| format!("Failed to create directory {}: {}", path, e))
}

/// Deletes a file or directory recursively.
#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Ok(());
    }
    if target.is_dir() {
        fs::remove_dir_all(target).map_err(|e| format!("Failed to delete dir {}: {}", path, e))
    } else {
        fs::remove_file(target).map_err(|e| format!("Failed to delete file {}: {}", path, e))
    }
}

/// Renames or moves a file or directory.
#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<(), String> {
    let target = Path::new(&to);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent dir {}: {}", parent.display(), e))?;
        }
    }
    fs::rename(&from, &to).map_err(|e| format!("Failed to rename {} to {}: {}", from, to, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_vault_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("flint_test_{}_{}", label, nanos));
        fs::create_dir_all(&dir).expect("create temp vault dir");
        dir
    }

    #[test]
    fn write_read_rename_delete_roundtrip() {
        let root = temp_vault_dir("roundtrip");
        let sub_dir = root.join("projects");
        create_dir(sub_dir.to_string_lossy().to_string()).expect("create_dir");

        let note_path = sub_dir.join("hello.md");
        write_text_file(
            note_path.to_string_lossy().to_string(),
            "# Hello\nWorld".to_string(),
        )
        .expect("write_text_file");

        let content =
            read_text_file(note_path.to_string_lossy().to_string()).expect("read_text_file");
        assert_eq!(content, "# Hello\nWorld");

        let renamed_path = sub_dir.join("renamed.md");
        rename_path(
            note_path.to_string_lossy().to_string(),
            renamed_path.to_string_lossy().to_string(),
        )
        .expect("rename_path");
        assert!(!note_path.exists());
        assert!(renamed_path.exists());

        delete_path(renamed_path.to_string_lossy().to_string()).expect("delete_path file");
        assert!(!renamed_path.exists());

        delete_path(root.to_string_lossy().to_string()).expect("delete_path root");
        assert!(!root.exists());
    }

    #[test]
    fn read_vault_tree_skips_hidden_and_node_modules() {
        let root = temp_vault_dir("tree");
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/ignored.md"), "ignore").unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("node_modules/pkg/readme.md"), "ignore").unwrap();
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::write(root.join("root.md"), "Root").unwrap();
        fs::write(root.join("notes/sub.md"), "Sub").unwrap();
        fs::write(root.join("notes/not_md.txt"), "skip").unwrap();

        let tree = read_vault_tree(root.to_string_lossy().to_string()).expect("read_vault_tree");
        assert_eq!(tree.folders, vec!["notes".to_string()]);
        assert_eq!(tree.notes.len(), 2);
        assert_eq!(tree.notes[0].path, "notes/sub");
        assert_eq!(tree.notes[0].name, "sub");
        assert_eq!(tree.notes[1].path, "root");
        assert_eq!(tree.notes[1].name, "root");

        delete_path(root.to_string_lossy().to_string()).unwrap();
    }
}
