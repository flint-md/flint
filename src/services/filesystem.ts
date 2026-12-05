// ============================================================
// Flint File System Service
// Uses Tauri native commands when running in desktop mode, and
// the Web File System Access API + IndexedDB in browser mode.
// ============================================================

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';

const DB_NAME = 'flint-fs';
const STORE_NAME = 'handles';
const DB_VERSION = 1;
const TAURI_HANDLE_PREFIX = 'flint_vault_handle_';

export interface TauriVaultHandle {
  kind: 'tauri';
  path: string;
  name: string;
}

export type VaultHandle = FileSystemDirectoryHandle | TauriVaultHandle;

interface VaultTree {
  root: string;
  name: string;
  folders: string[];
  notes: Array<{ name: string; content: string; path: string }>;
}

function isTauriHandle(handle: VaultHandle): handle is TauriVaultHandle {
  return (handle as TauriVaultHandle).kind === 'tauri';
}

function basename(folderPath: string): string {
  const normalized = folderPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function joinPath(root: string, rel: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  const cleanRoot = root.replace(/[\\/]+$/, '');
  const cleanRel = rel.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep);
  return `${cleanRoot}${sep}${cleanRel}`;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function pickVaultDirectory(): Promise<VaultHandle | null> {
  if (isTauri()) {
    const selected = await invoke<string | null>('pick_vault_folder');
    if (!selected) return null;
    return {
      kind: 'tauri',
      path: selected,
      name: basename(selected),
    };
  }

  if (!('showDirectoryPicker' in window) || !window.showDirectoryPicker) {
    return null;
  }
  return await window.showDirectoryPicker();
}

export async function storeHandle(vaultId: string, handle: VaultHandle): Promise<void> {
  if (isTauriHandle(handle)) {
    localStorage.setItem(`${TAURI_HANDLE_PREFIX}${vaultId}`, JSON.stringify(handle));
    return;
  }

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(handle, vaultId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getHandle(vaultId: string): Promise<VaultHandle | null> {
  if (isTauri()) {
    const raw = localStorage.getItem(`${TAURI_HANDLE_PREFIX}${vaultId}`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as TauriVaultHandle;
      if (parsed && parsed.kind === 'tauri' && parsed.path) {
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  }

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(vaultId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function removeHandle(vaultId: string): Promise<void> {
  if (isTauri()) {
    localStorage.removeItem(`${TAURI_HANDLE_PREFIX}${vaultId}`);
    return;
  }

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(vaultId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function requestPermission(handle: VaultHandle): Promise<boolean> {
  if (isTauriHandle(handle)) {
    return true;
  }

  try {
    if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
    const result = await handle.requestPermission({ mode: 'readwrite' });
    return result === 'granted';
  } catch {
    return false;
  }
}

// Read all .md files from a directory (flat, non-recursive for safety)
export async function readMarkdownFiles(handle: VaultHandle): Promise<Array<{ name: string; content: string }>> {
  if (isTauriHandle(handle)) {
    const tree = await invoke<VaultTree>('read_vault_tree', { root: handle.path });
    return tree.notes
      .filter((n) => !n.path.includes('/'))
      .map((n) => ({ name: n.name, content: n.content }));
  }

  const files: Array<{ name: string; content: string }> = [];
  for await (const entry of handle.values()) {
    if (entry.kind === 'file' && entry.name.endsWith('.md')) {
      const fileHandle = entry as FileSystemFileHandle;
      const file = await fileHandle.getFile();
      const content = await file.text();
      files.push({ name: entry.name.replace(/\.md$/, ''), content });
    }
  }
  return files;
}

// Read .md files from subdirectories too
export async function readAllMarkdownFiles(
  handle: VaultHandle,
  prefix = ''
): Promise<Array<{ name: string; content: string; path: string }>> {
  if (isTauriHandle(handle)) {
    const tree = await invoke<VaultTree>('read_vault_tree', { root: handle.path });
    return tree.notes;
  }

  const files: Array<{ name: string; content: string; path: string }> = [];

  for await (const entry of handle.values()) {
    if (entry.kind === 'file' && entry.name.endsWith('.md')) {
      const fileHandle = entry as FileSystemFileHandle;
      const file = await fileHandle.getFile();
      const content = await file.text();
      const noteName = entry.name.replace(/\.md$/, '');
      files.push({ name: noteName, content, path: prefix ? `${prefix}/${noteName}` : noteName });
    } else if (entry.kind === 'directory' && !entry.name.startsWith('.')) {
      const subHandle = entry as FileSystemDirectoryHandle;
      const subFiles = await readAllMarkdownFiles(subHandle, prefix ? `${prefix}/${entry.name}` : entry.name);
      files.push(...subFiles);
    }
  }

  return files;
}

// Write a markdown file to the directory
export async function writeMarkdownFile(
  handle: VaultHandle,
  fileName: string,
  content: string
): Promise<void> {
  const name = fileName.endsWith('.md') ? fileName : `${fileName}.md`;
  if (isTauriHandle(handle)) {
    await invoke('write_text_file', {
      path: joinPath(handle.path, name),
      content,
    });
    return;
  }

  const fileHandle = await handle.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

// Delete a markdown file from the directory
export async function deleteMarkdownFile(
  handle: VaultHandle,
  fileName: string
): Promise<void> {
  const name = fileName.endsWith('.md') ? fileName : `${fileName}.md`;
  if (isTauriHandle(handle)) {
    await invoke('delete_path', {
      path: joinPath(handle.path, name),
    });
    return;
  }

  await handle.removeEntry(name);
}

// Create a subdirectory
export async function createDirectory(
  handle: VaultHandle,
  dirName: string
): Promise<VaultHandle> {
  if (isTauriHandle(handle)) {
    const dirPath = joinPath(handle.path, dirName);
    await invoke('create_dir', { path: dirPath });
    return { kind: 'tauri', path: dirPath, name: basename(dirPath) };
  }

  return await handle.getDirectoryHandle(dirName, { create: true });
}

// Rename or move a file/directory inside a Tauri vault
export async function renameVaultPath(
  handle: VaultHandle,
  fromRel: string,
  toRel: string
): Promise<void> {
  if (isTauriHandle(handle)) {
    await invoke('rename_path', {
      from: joinPath(handle.path, fromRel),
      to: joinPath(handle.path, toRel),
    });
  }
}

// Check if File System Access API or Tauri native FS is available
export function isFileSystemSupported(): boolean {
  return isTauri() || 'showDirectoryPicker' in window;
}
