import { useState, useEffect } from 'react';
import { useStore } from '../store';
import { Plus, Trash2, Lock, FolderOpen, Folder, AlertCircle, X } from 'lucide-react';
import { FlintLogo } from './FlintLogo';
import {
  isFileSystemSupported,
  pickVaultDirectory,
  readAllMarkdownFiles,
  storeHandle,
  requestPermission,
  getHandle,
} from '../services/filesystem';
import type { Note, Folder as FolderType } from '../types';
import { useTranslation } from 'react-i18next';

// showDirectoryPicker is declared in src/types/fs.d.ts

export function VaultScreen() {
  const { t } = useTranslation();
  const { state, dispatch, importNotes } = useStore();
  const [name, setName] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const colors = ['#888', '#777', '#999', '#aaa', '#666', '#bbb', '#555', '#999'];

  const create = () => {
    if (!name.trim()) return;
    const id = 'v' + Date.now();
    dispatch({ type: 'CREATE_VAULT', payload: { id, name: name.trim(), color: colors[Math.floor(Math.random() * colors.length)] } });
    dispatch({ type: 'OPEN_VAULT', payload: id });
    setName('');
    setShowNew(false);
  };

  const openFolderAsVault = async () => {
    setError('');
    setLoading(true);
    try {
      if (!isFileSystemSupported()) {
        setError(t('vault.browserNotSupported'));
        setLoading(false);
        return;
      }

      // Show folder picker
      const dirHandle = await pickVaultDirectory();
      if (!dirHandle) {
        setLoading(false);
        return;
      }
      const vaultName = dirHandle.name;

      // Check permission
      const permitted = await requestPermission(dirHandle);
      if (!permitted) {
        setError(t('vault.permissionDenied'));
        setLoading(false);
        return;
      }

      // Read all markdown files recursively
      const files = await readAllMarkdownFiles(dirHandle);

      // Convert to notes
      const folderMap = new Map<string, FolderType>();
      const notes: Note[] = files.map((f, i) => {
        // Create folder from directory path
        const pathParts = f.path.split('/');
        let folderId: string | null = null;
        if (pathParts.length > 1) {
          // Create parent folders
          let currentPath = '';
          for (let j = 0; j < pathParts.length - 1; j++) {
            const folderName = pathParts[j];
            currentPath = currentPath ? `${currentPath}/${folderName}` : folderName;
            if (!folderMap.has(currentPath)) {
              const fid = 'fdir_' + currentPath.replace(/[^a-zA-Z0-9]/g, '_');
              folderMap.set(currentPath, {
                id: fid,
                name: folderName,
                parentId: null,
                collapsed: false,
              });
            }
            const parentFolder = folderMap.get(currentPath);
            if (parentFolder) folderId = parentFolder.id;
          }
        }

        return {
          id: 'nimport_' + i + '_' + Date.now(),
          title: f.name,
          content: f.content,
          folderId,
          pinned: false,
          createdAt: Date.now() - (files.length - i) * 1000,
          updatedAt: Date.now(),
          filePath: f.path,
        };
      });

      const folders = Array.from(folderMap.values());

      // Create vault
      const vaultId = 'vfolder_' + Date.now();
      dispatch({
        type: 'CREATE_FOLDER_VAULT',
        payload: { id: vaultId, name: vaultName, color: '#888', folderPath: vaultName },
      });

      // Store the directory handle in IndexedDB
      await storeHandle(vaultId, dirHandle);

      // Open vault
      dispatch({ type: 'OPEN_VAULT', payload: vaultId });
      dispatch({ type: 'SET_FOLDER_HANDLE', payload: true });

      // Import the notes
      importNotes(notes, folders);

    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        // User cancelled
      } else {
        setError(err instanceof Error ? err.message : t('vault.failedToOpenFolder'));
      }
    }
    setLoading(false);
  };

  const reopenFolderVault = async (vaultId: string) => {
    setError('');
    setLoading(true);
    try {
      const handle = await getHandle(vaultId);
      if (!handle) {
        setError(t('vault.folderAccessLost'));
        setLoading(false);
        return;
      }
      const permitted = await requestPermission(handle);
      if (!permitted) {
        setError(t('vault.permissionDenied'));
        setLoading(false);
        return;
      }
      const files = await readAllMarkdownFiles(handle);

      const folderMap = new Map<string, FolderType>();
      const notes: Note[] = files.map((f, i) => {
        const pathParts = f.path.split('/');
        let folderId: string | null = null;
        if (pathParts.length > 1) {
          let currentPath = '';
          for (let j = 0; j < pathParts.length - 1; j++) {
            const folderName = pathParts[j];
            currentPath = currentPath ? `${currentPath}/${folderName}` : folderName;
            if (!folderMap.has(currentPath)) {
              const fid = 'fdir_' + currentPath.replace(/[^a-zA-Z0-9]/g, '_');
              folderMap.set(currentPath, { id: fid, name: folderName, parentId: null, collapsed: false });
            }
            const parentFolder = folderMap.get(currentPath);
            if (parentFolder) folderId = parentFolder.id;
          }
        }
        return {
          id: 'nimport_' + i + '_' + Date.now(),
          title: f.name,
          content: f.content,
          folderId,
          pinned: false,
          createdAt: Date.now() - (files.length - i) * 1000,
          updatedAt: Date.now(),
          filePath: f.path,
        };
      });

      const folders = Array.from(folderMap.values());
      dispatch({ type: 'OPEN_VAULT', payload: vaultId });
      dispatch({ type: 'SET_FOLDER_HANDLE', payload: true });
      importNotes(notes, folders);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('vault.failedToReopenFolder'));
    }
    setLoading(false);
  };

  const canClose = Boolean(state.activeVaultId);
  const close = () => {
    if (canClose) dispatch({ type: 'TOGGLE_VAULT_MODAL', payload: false });
  };

  useEffect(() => {
    if (!canClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canClose]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.6)',
        zIndex: 300,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={close}
    >
      <div
        className="animate-scale-in"
        style={{
          width: 560,
          maxWidth: '92vw',
          maxHeight: '85vh',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          overflow: 'hidden',
          boxShadow: 'var(--shadow-lg)',
          color: 'var(--text)',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between shrink-0"
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div className="flex items-center gap-2">
            <FlintLogo size={14} />
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>
              {t('vault.yourVaults')}
            </span>
          </div>
          {canClose && (
            <button
              onClick={close}
              aria-label={t('settings.closeAria')}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                display: 'flex',
              }}
              onMouseEnter={e => { e.currentTarget.style.color = 'var(--text)'; }}
              onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-muted)'; }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Body */}
        <div style={{ padding: '18px', overflowY: 'auto', background: 'var(--bg-surface)' }}>
          <div className="flex items-center justify-between" style={{ marginBottom: 16 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>{t('vault.appName')}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{t('vault.tagline')}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, color: 'var(--text-dim)' }}>
              <Lock size={10} /> {t('vault.offlineSecure')}
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2" style={{ padding: '10px 14px', background: 'var(--bg-deep)', border: '1px solid #e06c75', borderRadius: 8, marginBottom: 16, fontSize: 12, color: '#e06c75' }}>
              <AlertCircle size={14} /> {error}
            </div>
          )}

          {/* Existing vaults */}
          {state.vaults.length > 0 && (
            <div style={{ marginBottom: 18 }}>
              <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8, padding: '0 2px' }}>
                {t('vault.yourVaults')}
              </div>
              {state.vaults.map(vault => {
                const workspace = state.vaultData[vault.id];
                const noteCount = workspace?.notes.length || 0;
                const folderCount = workspace?.folders.length || 0;
                const isActive = vault.id === state.activeVaultId;
                return (
                <div key={vault.id}
                  className="flex items-center gap-3 cursor-pointer"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    marginBottom: 6,
                    background: isActive ? 'var(--bg-elevated)' : 'var(--bg-base)',
                    border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border)'}`,
                    transition: 'all 0.1s',
                  }}
                  onMouseEnter={e => { if (!isActive) { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.borderColor = 'var(--border-focus)'; } }}
                  onMouseLeave={e => { if (!isActive) { e.currentTarget.style.background = 'var(--bg-base)'; e.currentTarget.style.borderColor = 'var(--border)'; } }}
                  onClick={() => {
                    if (vault.isFolderVault) {
                      reopenFolderVault(vault.id);
                    } else {
                      dispatch({ type: 'OPEN_VAULT', payload: vault.id });
                    }
                  }}>
                  <div style={{ width: 32, height: 32, borderRadius: 8, background: 'var(--bg-deep)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--border-light)' }}>
                    {vault.isFolderVault ? <FolderOpen size={14} style={{ color: 'var(--text-muted)' }} /> : <FlintLogo size={16} />}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text)' }}>{vault.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>
                      {vault.isFolderVault ? (
                        <span className="flex items-center gap-1"><Folder size={9} /> {vault.folderPath}</span>
                      ) : (
                        <span>{t('vault.notesAndFolders', { notes: noteCount, folders: folderCount })}</span>
                      )}
                    </div>
                  </div>
                  <button
                    style={{ padding: 4, background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', borderRadius: 4, display: 'flex' }}
                    onMouseEnter={e => { e.currentTarget.style.color = '#e06c75'; }}
                    onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-dim)'; }}
                    onClick={e => { e.stopPropagation(); if (confirm(t('vault.deleteVaultConfirm', { name: vault.name }))) dispatch({ type: 'DELETE_VAULT', payload: vault.id }); }}>
                    <Trash2 size={13} />
                  </button>
                </div>
              );})}
            </div>
          )}

          {/* Open Folder as Vault - Primary action */}
          <button
            onClick={openFolderAsVault}
            disabled={loading}
            className="flex items-center justify-center gap-2"
            style={{
              width: '100%', padding: '11px 0',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-light)',
              borderRadius: 8,
              color: loading ? 'var(--text-dim)' : 'var(--text)',
              fontSize: 13, fontWeight: 600,
              cursor: loading ? 'wait' : 'pointer',
              transition: 'all 0.15s',
              marginBottom: 10,
            }}
            onMouseEnter={e => { if (!loading) { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.borderColor = 'var(--border-focus)'; } }}
            onMouseLeave={e => { if (!loading) { e.currentTarget.style.background = 'var(--bg-elevated)'; e.currentTarget.style.borderColor = 'var(--border-light)'; } }}>
            <FolderOpen size={16} />
            {loading ? t('vault.opening') : t('vault.openFolderAsVault')}
          </button>

          {!isFileSystemSupported() && (
            <p style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', marginBottom: 10 }}>
              {t('vault.browserHint')}
            </p>
          )}

          {/* Create empty vault */}
          {showNew ? (
            <div style={{ background: 'var(--bg-base)', border: '1px solid var(--border)', borderRadius: 10, padding: 14 }} className="animate-scale-in">
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 10 }}>{t('vault.createNewVault')}</div>
              <input type="text" placeholder={t('vault.vaultNamePlaceholder')} value={name}
                onChange={e => setName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') create(); if (e.key === 'Escape') setShowNew(false); }}
                autoFocus
                style={{ width: '100%', padding: '8px 12px', background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', fontSize: 13, outline: 'none', marginBottom: 10 }}
              />
              <div className="flex items-center gap-2">
                <button onClick={create}
                  style={{ flex: 1, padding: '8px 0', background: 'var(--accent)', color: '#ffffff', border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                  {t('vault.createVault')}
                </button>
                <button onClick={() => { setShowNew(false); setName(''); }}
                  style={{ padding: '8px 16px', background: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, cursor: 'pointer' }}>
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setShowNew(true)}
              className="flex items-center justify-center gap-2"
              style={{ width: '100%', padding: '10px 0', background: 'var(--bg-base)', border: '1px dashed var(--border-light)', borderRadius: 8, color: 'var(--text-secondary)', fontSize: 12, fontWeight: 500, cursor: 'pointer', transition: 'all 0.15s' }}
              onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.borderColor = 'var(--border-focus)'; e.currentTarget.style.color = 'var(--text)'; }}
              onMouseLeave={e => { e.currentTarget.style.background = 'var(--bg-base)'; e.currentTarget.style.borderColor = 'var(--border-light)'; e.currentTarget.style.color = 'var(--text-secondary)'; }}>
              <Plus size={14} /> {t('vault.createEmptyVault')}
            </button>
          )}

          {/* Footer */}
          <div className="text-center" style={{ marginTop: 18 }}>
            <div className="flex items-center justify-center gap-4" style={{ fontSize: 10, color: 'var(--text-dim)' }}>
              <span>{t('vault.encryptedStorage')}</span>
              <span>-</span>
              <span>{t('vault.zeroCloud')}</span>
              <span>-</span>
              <span>{t('vault.yourData')}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
