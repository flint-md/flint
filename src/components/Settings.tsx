import { useState, useEffect } from 'react';
import { useStore } from '../store';
import { FlintLogo, FlintLogoLarge } from './FlintLogo';
import { X, Type, Save, AlignLeft, Hash, WrapText, CheckSquare, Download, Upload, Trash2, Info, Brain, Wifi, WifiOff, RefreshCw, Globe, FolderOpen, FolderPlus } from 'lucide-react';
import { fetchOllamaModels, checkOllamaStatus, checkAgentStatus } from '../services/ollama';
import {
  isFileSystemSupported,
  pickVaultDirectory,
  readAllMarkdownFiles,
  requestPermission,
  storeHandle,
} from '../services/filesystem';
import type { Note, Folder, FlintSettings } from '../types';
import { useTranslation, Trans } from 'react-i18next';

export function SettingsPanel() {
  const { t } = useTranslation();
  const { state, dispatch } = useStore();
  const settings = state.appSettings;
  const setSettings = (updater: (s: FlintSettings) => FlintSettings) => {
    dispatch({ type: 'UPDATE_SETTINGS', payload: updater(settings) });
  };
  const [tab, setTab] = useState<'editor' | 'ai' | 'vault' | 'about'>('editor');
  const [models, setModels] = useState<string[]>([]);
  const [ollamaStatus, setOllamaStatus] = useState<'checking' | 'connected' | 'disconnected'>('checking');
  const [agentUp, setAgentUp] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  
  const isCredentialProvider = state.aiSettings.provider === 'openai' || state.aiSettings.provider === 'gemini' || state.aiSettings.provider === 'openai-compatible';
  const isApiProvider = isCredentialProvider;
  const isOpenAICompatible = state.aiSettings.provider === 'openai-compatible';



  useEffect(() => {
    const style = document.getElementById('flint-dynamic-style');
    if (style) {
      style.textContent = `.flint-editor { font-size: ${settings.fontSize}px; tab-size: ${settings.tabSize}; ${settings.wordWrap ? '' : 'white-space: pre; overflow-x: auto;'} }`;
    }
  }, [settings.fontSize, settings.tabSize, settings.wordWrap]);

  useEffect(() => {
    document.body.dataset.theme = settings.theme;
  }, [settings.theme]);

  // Check Ollama connection and auto-select model
  useEffect(() => {
    const check = async () => {
      const aUp = await checkAgentStatus();
      setAgentUp(aUp);
      if (state.aiSettings.provider === 'ollama') {
        const status = await checkOllamaStatus(state.aiSettings.ollamaUrl);
        setOllamaStatus(status);
        if (status === 'connected') {
          const fetchedModels = await fetchOllamaModels(state.aiSettings.ollamaUrl);
          setModels(fetchedModels);
          // Auto-select first model if none selected
          if (fetchedModels.length > 0 && !state.aiSettings.model) {
            dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: fetchedModels[0] } });
          }
        } else {
          setModels([]);
        }
      } else {
        setOllamaStatus('disconnected');
        setModels([]);
      }
    };
    check();
  }, [state.aiSettings.ollamaUrl, state.aiSettings.model, state.aiSettings.provider, dispatch]);

  const close = () => dispatch({ type: 'TOGGLE_SETTINGS' });

  const exportData = () => {
    const data = localStorage.getItem('flint-data') || '{}';
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'flint-vault-export.json'; a.click();
    URL.revokeObjectURL(url);
  };

  const importData = () => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json';
    input.onchange = (e: Event) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result as string);
          if (data.vaults) {
            dispatch({ type: 'SET_STATE', payload: data });
            close();
          }
        } catch { alert('Invalid file format'); }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const clearAll = () => {
    if (confirm('This will delete ALL your vaults and notes. Are you sure?')) {
      localStorage.removeItem('flint-data');
      localStorage.removeItem('flint-settings');
      window.location.reload();
    }
  };

  const refreshModels = async () => {
    setRefreshing(true);
    try {
      const aUp = await checkAgentStatus();
      setAgentUp(aUp);
      if (state.aiSettings.provider === 'ollama') {
        const status = await checkOllamaStatus(state.aiSettings.ollamaUrl);
        setOllamaStatus(status);
        if (status === 'connected') {
          const fetchedModels = await fetchOllamaModels(state.aiSettings.ollamaUrl);
          setModels(fetchedModels);
          if (fetchedModels.length > 0 && !state.aiSettings.model) {
            dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: fetchedModels[0] } });
          }
        }
      } else {
        setModels([]);
      }
    } catch {
      setOllamaStatus('disconnected');
    }
    setRefreshing(false);
  };

  

  const checkConnection = async () => {
    await refreshModels();
  };

  // Open a folder from system as a vault
  const openFolderAsVault = async () => {
    try {
      // Check if File System Access API or Tauri native FS is available
      if (!isFileSystemSupported()) {
        alert('Your browser does not support the File System Access API.\n\nTo use this feature, please use Chrome, Edge, or Opera.\n\nAlternatively, you can import .md files manually using the button below.');
        return;
      }
      const dirHandle = await pickVaultDirectory();
      if (!dirHandle) return;
      const permitted = await requestPermission(dirHandle);
      if (!permitted) return;

      const files = await readAllMarkdownFiles(dirHandle);
      const importedNotes: Note[] = [];
      const importedFolders: Folder[] = [];
      const folderMap = new Map<string, string>();

      // Create a root folder for this vault
      const rootFolderId = Math.random().toString(36).slice(2) + Date.now().toString(36);
      importedFolders.push({ id: rootFolderId, name: dirHandle.name, parentId: null, collapsed: false });

      for (const f of files) {
        const pathParts = f.path.split('/');
        let parentId = rootFolderId;
        if (pathParts.length > 1) {
          let currentPath = '';
          for (let j = 0; j < pathParts.length - 1; j++) {
            const folderName = pathParts[j];
            currentPath = currentPath ? `${currentPath}/${folderName}` : folderName;
            if (!folderMap.has(currentPath)) {
              const fid = Math.random().toString(36).slice(2) + Date.now().toString(36);
              folderMap.set(currentPath, fid);
              importedFolders.push({ id: fid, name: folderName, parentId, collapsed: false });
            }
            parentId = folderMap.get(currentPath)!;
          }
        }
        importedNotes.push({
          id: Math.random().toString(36).slice(2) + Date.now().toString(36),
          title: f.name,
          content: f.content,
          folderId: parentId,
          pinned: false,
          filePath: `${dirHandle.name}/${f.path}.md`,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      }

      if (importedNotes.length === 0) {
        alert('No .md files found in the selected folder.');
        return;
      }

      // Create a vault entry
      const vaultId = Math.random().toString(36).slice(2) + Date.now().toString(36);
      await storeHandle(vaultId, dirHandle);
      dispatch({ type: 'CREATE_FOLDER_VAULT', payload: { id: vaultId, name: dirHandle.name, color: '#888', folderPath: dirHandle.name } });
      dispatch({ type: 'IMPORT_NOTES', payload: { notes: importedNotes, folders: importedFolders } });
      dispatch({ type: 'SET_FOLDER_HANDLE', payload: true });
      dispatch({ type: 'OPEN_VAULT', payload: vaultId });
      close();
    } catch (err: unknown) {
      if (err instanceof Error && err.name !== 'AbortError') {
        alert('Error opening folder: ' + (err instanceof Error ? err.message : String(err)));
      }
    }
  };

  // Import individual .md files
  const importMarkdownFiles = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.md,.markdown,.txt';
    input.multiple = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (input as any).webkitdirectory = false;
    input.onchange = async (e: Event) => {
      const files = (e.target as HTMLInputElement).files;
      if (!files || files.length === 0) return;

      const importedNotes: Note[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        try {
          const content = await file.text();
          const title = file.name.replace(/\.(md|markdown|txt)$/, '');
          importedNotes.push({
            id: Math.random().toString(36).slice(2) + Date.now().toString(36) + i,
            title,
            content,
            folderId: null,
            pinned: false,
            createdAt: file.lastModified || Date.now(),
            updatedAt: file.lastModified || Date.now(),
          });
        } catch { /* skip */ }
      }

      if (importedNotes.length > 0) {
        dispatch({ type: 'IMPORT_NOTES', payload: { notes: [...state.notes, ...importedNotes], folders: state.folders } });
        close();
      }
    };
    input.click();
  };

  const vault = state.vaults.find(v => v.id === state.activeVaultId);
  const noteCount = state.notes.length;
  const folderCount = state.folders.length;
  const totalLinks = state.notes.reduce((acc, n) => {
    const matches = n.content.matchAll(/\[\[([^\]|]+?)(?:\|[^\]]+)?\]\]/g);
    let count = 0;
    for (const m of matches) {
      if (state.notes.find(nt => nt.title.toLowerCase() === m[1].toLowerCase())) count++;
    }
    return acc + count;
  }, 0);

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={close}>
      <div style={{ width: 560, maxHeight: '85vh', background: '#171b21', border: '1px solid #303744', borderRadius: 12, overflow: 'hidden', boxShadow: '0 18px 48px rgba(0,0,0,0.42)' }}
        onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-center justify-between" style={{ padding: '14px 18px', borderBottom: '1px solid #303744', background: 'linear-gradient(180deg, #1e232b, #171b21)' }}>
          <div className="flex items-center gap-2">
            <FlintLogo size={14} />
            <span style={{ fontSize: 14, fontWeight: 600, color: '#d5dbe5' }}>{t('settings.title')}</span>
          </div>
          <button 
            onClick={close} 
            aria-label={t('settings.closeAria')}
            style={{ background: 'none', border: 'none', color: '#768193', cursor: 'pointer', display: 'flex' }}
            onMouseEnter={e => { e.currentTarget.style.color = '#d2d8e2'; }}
            onMouseLeave={e => { e.currentTarget.style.color = '#768193'; }}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex" style={{ borderBottom: '1px solid #303744', background: '#161a20' }}>
          {(['editor', 'ai', 'vault', 'about'] as const).map(tb => (
            <button
              key={tb}
              onClick={() => setTab(tb)}
              aria-label={`${tb === 'ai' ? 'AI' : tb} settings`}
              style={{
                flex: 1, padding: '10px', background: 'none', border: 'none', cursor: 'pointer',
                fontSize: 12, fontWeight: 500, textTransform: 'capitalize',
                color: tab === tb ? '#d5dbe5' : '#7a8597',
                borderBottom: tab === tb ? '2px solid #93a4c0' : '2px solid transparent',
                transition: 'all 0.15s',
              }}>
              {tb === 'ai' ? 'AI' : tb}
            </button>
          ))}
        </div>

        {/* Content */}
        <div style={{ padding: '18px', overflowY: 'auto', maxHeight: 'calc(85vh - 110px)', background: 'linear-gradient(180deg, rgba(255,255,255,0.015), transparent 240px)' }}>

          {tab === 'editor' && (
            <div className="flex flex-col gap-5">
              <SettingRow icon={<Type size={14} />} label={t('settings.fontSize')} value={`${settings.fontSize}px`}>
                <label htmlFor="font-size-slider" className="sr-only">{t('settings.fontSizeHelp')}</label>
                <input 
                  id="font-size-slider"
                  type="range" 
                  min={10} 
                  max={24} 
                  value={settings.fontSize}
                  aria-label={t('settings.fontSize')}
                  onChange={e => setSettings(s => ({ ...s, fontSize: parseInt(e.target.value) }))}
                  style={{ flex: 1, accentColor: '#666' }} />
              </SettingRow>
              <SettingRow icon={<Globe size={14} />} label={t('settings.language')}>
                <label htmlFor="lang-select" className="sr-only">{t('settings.language')}</label>
                <select
                  id="lang-select"
                  value={settings.language}
                  onChange={e => setSettings(s => ({ ...s, language: e.target.value as FlintSettings['language'] }))}
                  style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }}>
                  <option value="en">English</option>
                  <option value="de">Deutsch</option>
                  <option value="fr">Français</option>
                  <option value="ru">Русский</option>
                </select>
              </SettingRow>
              <SettingRow icon={<Type size={14} />} label={t('settings.appTheme')}>
                <label htmlFor="theme-select" className="sr-only">{t('settings.selectThemeLabel')}</label>
                <select
                  id="theme-select"
                  value={settings.theme}
                  aria-label={t('settings.themeAria')}
                  onChange={e => setSettings(s => ({ ...s, theme: e.target.value as FlintSettings['theme'] }))}
                  style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }}>
                  <option value="dark">{t('settings.themeDark')}</option>
                  <option value="light">{t('settings.themeLight')}</option>
                  <option value="rose">{t('settings.themeRose')}</option>
                  <option value="ocean">{t('settings.themeOcean')}</option>
                  <option value="forest">{t('settings.themeForest')}</option>
                  <option value="amber">{t('settings.themeAmber')}</option>
                </select>
              </SettingRow>
              <SettingRow icon={<Hash size={14} />} label={t('settings.tabSize')} value={`${settings.tabSize}`}>
                <label htmlFor="tab-size-slider" className="sr-only">{t('settings.tabSizeHelp')}</label>
                <input 
                  id="tab-size-slider"
                  type="range" 
                  min={2} 
                  max={8} 
                  step={2} 
                  value={settings.tabSize}
                  aria-label={t('settings.tabSize')}
                  onChange={e => setSettings(s => ({ ...s, tabSize: parseInt(e.target.value) }))}
                  style={{ flex: 1, accentColor: '#666' }} />
              </SettingRow>
              <SettingRow icon={<WrapText size={14} />} label={t('settings.wordWrap')}>
                <Toggle checked={settings.wordWrap} onChange={v => setSettings(s => ({ ...s, wordWrap: v }))} />
              </SettingRow>
              <SettingRow icon={<Save size={14} />} label={t('settings.autoSave')}>
                <Toggle checked={settings.autoSave} onChange={v => setSettings(s => ({ ...s, autoSave: v }))} />
              </SettingRow>
              <SettingRow icon={<CheckSquare size={14} />} label={t('settings.spellCheck')}>
                <Toggle checked={settings.spellCheck} onChange={v => setSettings(s => ({ ...s, spellCheck: v }))} />
              </SettingRow>
              <SettingRow icon={<AlignLeft size={14} />} label={t('settings.lineNumbers')}>
                <Toggle checked={settings.showLineNumbers} onChange={v => setSettings(s => ({ ...s, showLineNumbers: v }))} />
              </SettingRow>
              <SettingRow icon={<Type size={14} />} label={t('settings.editorStyle')}>
                <label htmlFor="editor-style-select" className="sr-only">{t('settings.selectEditorStyle')}</label>
                <select
                  id="editor-style-select"
                  value={settings.editorStyle}
                  aria-label={t('settings.editorStyle')}
                  onChange={e => setSettings(s => ({ ...s, editorStyle: e.target.value as 'split' | 'tiptap' }))}
                  style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }}>
                  <option value="split">{t('settings.editorClassic')}</option>
                  <option value="tiptap">{t('settings.editorTiptap')}</option>
                </select>
              </SettingRow>
            </div>
          )}

          {tab === 'ai' && (
            <div className="flex flex-col gap-5">
              {/* Connection status */}
              <div style={{ padding: 14, background: '#0d0d0d', borderRadius: 8, border: '1px solid #1a1a1a' }}>
                <div className="flex items-center justify-between" style={{ marginBottom: 8 }}>
                  <div className="flex items-center gap-2">
                    <Brain size={16} style={{ color: '#666' }} />
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#888' }}>{t('settings.aiAgent')}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1" style={{ fontSize: 10, color: agentUp ? '#5a5' : '#655' }}>
                      {agentUp ? <Wifi size={10} /> : <WifiOff size={10} />}
                      {agentUp ? t('settings.agentRunning') : t('settings.agentDown')}
                    </div>
                    <button onClick={checkConnection} style={{ padding: '5px 8px', background: '#141414', border: '1px solid #1a1a1a', borderRadius: 5, color: '#888', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontSize: 10 }}>
                      <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
                      {refreshing ? 'Checking' : 'Check connection'}
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: 11, color: '#95a1b3', lineHeight: 1.6 }}>
                  {!agentUp
                    ? t('settings.agentOffline')
                    : state.aiSettings.provider === 'ollama' && ollamaStatus === 'connected'
                    ? t('settings.agentRunningOllama', { 
                        count: models.length, 
                        models: models.slice(0, 3).join(', ') 
                      }) + (models.length > 3 ? '...' : '')
                    : state.aiSettings.provider === 'ollama' && ollamaStatus === 'disconnected'
                    ? t('settings.agentRunningButOllamaDown')
                    : state.aiSettings.provider === 'ollama'
                    ? t('settings.checking')
                    : t('settings.agentRunningApi')}
                </div>
              </div>

              <SettingRow icon={<Brain size={14} />} label={t('ai.provider')}>
                <select value={state.aiSettings.provider}
                  onChange={e => dispatch({
                    type: 'UPDATE_AI_SETTINGS',
                    payload: {
                      provider: e.target.value as 'ollama',
                    },
                  })}
                  style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }}>
                  <option value="ollama">{t('common.ollamaLocal')}</option>
                </select>
              </SettingRow>

              {state.aiSettings.provider === 'ollama' && (
                <SettingRow icon={<Wifi size={14} />} label={t('settings.ollamaUrl')}>
                  <label htmlFor="ollama-url" className="sr-only">{t('settings.ollamaUrl')}</label>
                  <input 
                    id="ollama-url"
                    type="text" 
                    value={state.aiSettings.ollamaUrl}
                    aria-label={t('settings.ollamaUrl')}
                    onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { ollamaUrl: e.target.value } })}
                    style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }} />
                </SettingRow>
              )}

              {isApiProvider && (
                <SettingRow icon={<Brain size={14} />} label={t('settings.apiKey')}>
                  <label htmlFor="api-key" className="sr-only">{t('settings.apiKey')}</label>
                  <input 
                    id="api-key"
                    type="password" 
                    value={state.aiSettings.apiKey}
                    aria-label={t('settings.apiKey')}
                    onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { apiKey: e.target.value } })}
                    placeholder={state.aiSettings.provider === 'openai' ? 'sk-...' : state.aiSettings.provider === 'gemini' ? 'AIza...' : 'Paste provider key'}
                    style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }} />
                </SettingRow>
              )}

              {isOpenAICompatible && (
                <SettingRow icon={<Globe size={14} />} label={t('settings.apiBaseUrl')}>
                  <label htmlFor="api-base-url" className="sr-only">{t('settings.apiBaseUrlHelp')}</label>
                  <input 
                    id="api-base-url"
                    type="text" 
                    value={state.aiSettings.apiBaseUrl}
                    aria-label={t('settings.apiBaseUrl')}
                    onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { apiBaseUrl: e.target.value } })}
                    placeholder="https://api.provider.com/v1"
                    style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }} />
                </SettingRow>
              )}


              <SettingRow icon={<Brain size={14} />} label={t('settings.model')}>
                <div className="flex items-center gap-2" style={{ flex: 1 }}>
                  <select value={state.aiSettings.model}
                    onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: e.target.value } })}
                    style={{ flex: 1, background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 4, padding: '5px 8px', color: '#aaa', fontSize: 12, outline: 'none' }}>
                    {models.length === 0
                      ? <option value="">{t('common.noModelsFound')}</option>
                      : models.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
              </SettingRow>



              {/* Internet Access */}
              <div style={{ padding: 14, background: '#0d0d0d', borderRadius: 8, border: `1px solid ${state.aiSettings.internetAccess ? '#1a2a1a' : '#1a1a1a'}` }}>
                <div className="flex items-center justify-between" style={{ marginBottom: 8 }}>
                  <div className="flex items-center gap-2">
                    <Globe size={16} style={{ color: state.aiSettings.internetAccess ? '#5a5' : '#444' }} />
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#888' }}>{t('settings.internetAccess')}</span>
                  </div>
                  <Toggle
                    checked={state.aiSettings.internetAccess}
                    onChange={v => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { internetAccess: v } })}
                  />
                </div>
                <div style={{ fontSize: 11, color: '#444', lineHeight: 1.6 }}>
                  {state.aiSettings.internetAccess
                    ? t('settings.internetAccessOn')
                    : t('settings.internetAccessOff')}
                </div>
              </div>

              {/* Context notes */}
              <SettingRow icon={<Hash size={14} />} label={t('settings.maxContextNotes')} value={`${state.aiSettings.maxContextNotes}`}>
                <input type="range" min={2} max={20} value={state.aiSettings.maxContextNotes}
                  onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { maxContextNotes: parseInt(e.target.value) } })}
                  style={{ flex: 1, accentColor: '#666' }} />
              </SettingRow>

              {/* Temperature */}
              <SettingRow icon={<AlignLeft size={14} />} label={t('settings.temperature')} value={state.aiSettings.temperature.toFixed(2)}>
                <input type="range" min={0} max={200} value={Math.round(state.aiSettings.temperature * 100)}
                  onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { temperature: parseInt(e.target.value) / 100 } })}
                  style={{ flex: 1, accentColor: '#666' }} />
              </SettingRow>

              <SettingRow icon={<Hash size={14} />} label={t('settings.maxOutputTokens')} value={`${state.aiSettings.maxOutputTokens}`}>
                <input type="range" min={64} max={1024} step={32} value={state.aiSettings.maxOutputTokens}
                  onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { maxOutputTokens: parseInt(e.target.value) } })}
                  style={{ flex: 1, accentColor: '#666' }} />
              </SettingRow>



              {/* How it works */}
              <div style={{ padding: 12, background: '#060606', borderRadius: 6, border: '1px solid #151515' }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: '#555', marginBottom: 6 }}>{t('settings.howItWorksTitle')}</div>
                <div style={{ fontSize: 10, color: '#3a3a3a', lineHeight: 1.6 }}>
                  • {t('settings.buildsResponsesFrom')}<strong style={{ color: '#555' }}>{t('settings.noteMemoryGraph')}</strong><br />
                  • {t('settings.worksWith')}<strong style={{ color: '#555' }}>{t('settings.supportedProviders')}</strong><br />
                  • {t('settings.pasteApiKey')}<br />
                  • {t('settings.requestsRoutedThrough')}<strong style={{ color: '#555' }}>Python agent</strong><br />
                  • {t('settings.usesYourNotesAsMemory')}<strong style={{ color: '#555' }}>{t('settings.notesAsMemory')}</strong>{t('settings.notesAsMemoryDesc')}<br />
                  • {t('settings.followsGraphConnections')}<strong style={{ color: '#555' }}>{t('settings.graphConnections')}</strong>{t('settings.graphConnectionsDesc')}<br />
                  • <strong style={{ color: '#555' }}>{t('settings.internetAccess')}</strong>{t('settings.internetAccessDesc')}<br />
                  • {t('settings.stillRun')}<strong style={{ color: '#555' }}>{t('settings.fullyLocal')}</strong>{t('settings.fullyLocalDesc')}<br />
                  • {t('settings.Install local models')}<code style={{ background: '#111', padding: '1px 4px', borderRadius: 2 }}>{t('settings.ollamaPull')}</code>
                </div>
              </div>
            </div>
          )}

          {tab === 'vault' && (
            <div className="flex flex-col gap-5">
              {/* Current vault info */}
              <div style={{ padding: 14, background: '#0d0d0d', borderRadius: 8, border: '1px solid #1a1a1a' }}>
                <div style={{ fontSize: 12, color: '#666', marginBottom: 6 }}>{t('settings.currentVault')}</div>
                <div style={{ fontSize: 15, fontWeight: 600, color: '#aaa', marginBottom: 10 }}>{vault?.name || 'None'}</div>
                {vault?.isFolderVault && vault.folderPath && (
                  <div style={{ fontSize: 10, color: '#444', marginBottom: 8, padding: '4px 8px', background: '#080808', borderRadius: 4, border: '1px solid #151515', wordBreak: 'break-all' }}>
                     {vault.folderPath}
                  </div>
                )}
                <div className="flex gap-4" style={{ fontSize: 11, color: '#444' }}>
                  <span>{noteCount} {t('settings.notes')}</span>
                  <span>{folderCount} {t('settings.folders')}</span>
                  <span>{totalLinks} {t('settings.links')}</span>
                </div>
              </div>

              {/* Open folder as vault */}
              <div style={{ padding: 14, background: '#0d0d0d', borderRadius: 8, border: '1px solid #1a1a1a' }}>
                <div className="flex items-center gap-2" style={{ marginBottom: 8 }}>
                  <FolderOpen size={16} style={{ color: '#666' }} />
                  <span style={{ fontSize: 13, fontWeight: 600, color: '#888' }}>{t('settings.openFolderAsVault')}</span>
                </div>
                <div style={{ fontSize: 11, color: '#444', lineHeight: 1.6, marginBottom: 10 }}>
                  {t('settings.selectFolder')} <code style={{ background: '#111', padding: '1px 4px', borderRadius: 2 }}>.md</code> {t('settings.mdFiles')}
                </div>
                <button onClick={openFolderAsVault}
                  className="flex items-center gap-2"
                  style={{ padding: '10px 14px', background: '#111', border: '1px solid #222', borderRadius: 6, color: '#999', cursor: 'pointer', fontSize: 12, width: '100%', textAlign: 'left' }}>
                  <FolderOpen size={14} /> {t('settings.chooseFolder')}
                </button>
              </div>

              {/* Import .md files */}
              <div style={{ padding: 14, background: '#0d0d0d', borderRadius: 8, border: '1px solid #1a1a1a' }}>
                <div className="flex items-center gap-2" style={{ marginBottom: 8 }}>
                  <FolderPlus size={16} style={{ color: '#666' }} />
                  <span style={{ fontSize: 13, fontWeight: 600, color: '#888' }}>{t('settings.importMarkdown')}</span>
                </div>
                <div style={{ fontSize: 11, color: '#444', lineHeight: 1.6, marginBottom: 10 }}>
                  {t('settings.selectmult')}<code style={{ background: '#111', padding: '1px 4px', borderRadius: 2 }}>.md</code>{t('settings.mdFiles2')}
                </div>
                <button onClick={importMarkdownFiles}
                  className="flex items-center gap-2"
                  style={{ padding: '10px 14px', background: '#111', border: '1px solid #222', borderRadius: 6, color: '#999', cursor: 'pointer', fontSize: 12, width: '100%', textAlign: 'left' }}>
                  <FolderPlus size={14} /> {t('settings.selectFiles')}
                </button>
              </div>

              {/* Data management */}
              <div className="flex flex-col gap-2">
                <div style={{ fontSize: 11, fontWeight: 600, color: '#555', marginBottom: 4 }}>{t('settings.dataManagement')}</div>
                <button onClick={exportData}
                  className="flex items-center gap-2"
                  style={{ padding: '10px 14px', background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 6, color: '#777', cursor: 'pointer', fontSize: 12, textAlign: 'left', width: '100%' }}>
                  <Download size={14} /> {t('settings.exportVaultData')}
                </button>
                <button onClick={importData}
                  className="flex items-center gap-2"
                  style={{ padding: '10px 14px', background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 6, color: '#777', cursor: 'pointer', fontSize: 12, textAlign: 'left', width: '100%' }}>
                  <Upload size={14} /> {t('settings.importVaultData')}
                </button>
                <button onClick={clearAll}
                  className="flex items-center gap-2"
                  style={{ padding: '10px 14px', background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: 6, color: '#664444', cursor: 'pointer', fontSize: 12, textAlign: 'left', width: '100%' }}>
                  <Trash2 size={14} /> {t('settings.clearAllData')}
                </button>
              </div>
            </div>
          )}

          {tab === t('about') && (
            <div className="flex flex-col gap-4" style={{ textAlign: 'center', paddingTop: 20 }}>
              <div style={{ width: 56, height: 56, borderRadius: 14, margin: '0 auto', border: '1px solid #1a1a1a', background: '#0a0a0a', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <FlintLogoLarge size={28} />
              </div>
              <div>
                <div style={{ fontSize: 18, fontWeight: 700, color: '#999' }}>{t('settings.aboutName')}</div>
                <div style={{ fontSize: 11, color: '#444', marginTop: 4 }}>{t('settings.version')}</div>
              </div>
              <div style={{ fontSize: 12, color: '#555', lineHeight: 1.6, maxWidth: 340, margin: '0 auto' }}>
                <Trans 
                i18nKey="settings.aboutDescription"
                components={{ strong: <strong /> }}
                />
              </div>
              <div style={{ fontSize: 10, color: '#333', marginTop: 8 }}>
                <Info size={10} style={{ display: 'inline', marginRight: 4 }} />
                {t('settings.aboutFooter')}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SettingRow({ icon, label, value, children }: { icon: React.ReactNode; label: string; value?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span style={{ color: '#444', display: 'flex' }}>{icon}</span>
      <span style={{ fontSize: 12, color: '#777', flex: 1 }}>{label}</span>
      {value && <span style={{ fontSize: 11, color: '#444', marginRight: 8 }}>{value}</span>}
      {children}
    </div>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div onClick={() => onChange(!checked)}
      style={{
        width: 36, height: 20, borderRadius: 10, cursor: 'pointer',
        background: checked ? '#444' : '#1a1a1a', position: 'relative',
        transition: 'background 0.2s', border: `1px solid ${checked ? '#555' : '#222'}`,
      }}>
      <div style={{
        width: 14, height: 14, borderRadius: 7, background: checked ? '#ccc' : '#444',
        position: 'absolute', top: 2, left: checked ? 18 : 2,
        transition: 'all 0.2s',
      }} />
    </div>
  );
}
