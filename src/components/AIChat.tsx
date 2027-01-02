import { useState, useRef, useEffect, useCallback } from 'react';
import { useStore } from '../store';
import { askFlintAI, PROVIDER_PRESETS, testProviderConnection } from '../services/ollama';
import { FlintLogo } from './FlintLogo';
import { ThemedSelect } from './ThemedSelect';
import { X, Send, Trash2, User, Loader2, Settings, Wifi, WifiOff, Globe, Brain, BookOpen, Network, Sparkles, Zap, RefreshCw, ChevronDown, ChevronRight, Copy, Check, RotateCcw, AlertCircle, Square } from 'lucide-react';
import type { AIAction, AIProvider, ContextScope } from '../types';
import { useTranslation } from 'react-i18next';

export function AIChat() {
  const { t } = useTranslation();
  const { state, dispatch } = useStore();
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamContent, setStreamContent] = useState('');
  const [streamThinking, setStreamThinking] = useState('');
  const [connectionStatus, setConnectionStatus] = useState<'checking' | 'connected' | 'disconnected'>('checking');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [showScopePicker, setShowScopePicker] = useState(false);
  const [contextPreview, setContextPreview] = useState<string | null>(null);
  const [memoryStats, setMemoryStats] = useState({ notes: 0, connections: 0, tags: 0 });
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);

  const { aiMessages, aiSettings, notes, activeNoteId, openTabs } = state;

  // Calculate memory stats
  useEffect(() => {
    const connections = new Set<string>();
    let tags = 0;
    const noteTitleMap = new Map(notes.map(n => [n.title.toLowerCase(), n.id]));

    notes.forEach(n => {
      const matches = n.content.matchAll(/\[\[([^\]|]+?)(?:\|[^\]]+)?\]\]/g);
      for (const m of matches) {
        const targetId = noteTitleMap.get(m[1].toLowerCase());
        if (targetId && targetId !== n.id) {
          connections.add([n.id, targetId].sort().join('-'));
        }
      }
      const tagMatches = n.content.matchAll(/#(\w[\w-]*)/g);
      for (const _ of tagMatches) tags++;
    });
    setMemoryStats({ notes: notes.length, connections: connections.size, tags });
  }, [notes]);

  const runConnectionCheck = useCallback(async () => {
    setRefreshing(true);
    setConnectionStatus('checking');
    const res = await testProviderConnection(aiSettings);
    setModels(res.models);
    setConnectionStatus(res.connected ? 'connected' : 'disconnected');
    setConnectionError(res.error || null);
    if (res.connected && res.models.length > 0 && (!aiSettings.model || !res.models.includes(aiSettings.model))) {
      dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: res.models[0] } });
    }
    setRefreshing(false);
  }, [aiSettings, dispatch]);

  // Check provider connection and fetch available models
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const res = await testProviderConnection(aiSettings);
      if (cancelled) return;
      setModels(res.models);
      setConnectionStatus(res.connected ? 'connected' : 'disconnected');
      setConnectionError(res.error || null);
      if (res.connected && res.models.length > 0 && (!aiSettings.model || !res.models.includes(aiSettings.model))) {
        dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: res.models[0] } });
      }
    };
    check();
    const interval = setInterval(check, 15000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [aiSettings.provider, aiSettings.ollamaUrl, aiSettings.apiKey, aiSettings.apiBaseUrl, dispatch]);

  // Scroll to bottom
  useEffect(() => {
    if (shouldAutoScrollRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [aiMessages, streamContent, streamThinking]);

  const handleMessagesScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 120;
  };

  const resolveTargetNoteId = (action: AIAction): string | null => {
    if (action.target === 'active') return activeNoteId;
    if (action.target === 'id' && action.noteId) return action.noteId;
    if (action.target === 'title' && action.matchTitle) {
      const match = notes.find(n => n.title.toLowerCase() === action.matchTitle!.toLowerCase());
      return match?.id || null;
    }
    return activeNoteId;
  };

  const applyAIActions = (actions: AIAction[]) => {
    const summaries: string[] = [];
    const editableIds = new Set(openTabs);
    actions.forEach(action => {
      const noteId = resolveTargetNoteId(action);
      const targetLabel = noteId ? notes.find(note => note.id === noteId)?.title || 'note' : 'note';
      const requiresOpenTarget = action.type !== 'create_note';
      if (requiresOpenTarget && (!noteId || !editableIds.has(noteId))) {
        summaries.push(t('ai.actionBlocked', { action: action.type.replace('_', ' '), title: targetLabel }));
        return;
      }
      if (action.type === 'rename_note') {
        if (!noteId || !action.title) return;
        dispatch({ type: 'RENAME_NOTE', payload: { id: noteId, title: action.title } });
        summaries.push(t('ai.actionRenamed', { title: action.title }));
      }
      if (action.type === 'update_note') {
        if (!noteId || !action.content) return;
        dispatch({ type: 'UPDATE_NOTE', payload: { id: noteId, content: action.content } });
        summaries.push(t('ai.actionUpdated'));
      }
      if (action.type === 'create_note' && action.title) {
        const newNote = {
          id: Math.random().toString(36).slice(2) + Date.now().toString(36),
          title: action.title,
          content: action.content || '# ' + action.title + '\n\n',
          folderId: null,
          pinned: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        dispatch({ type: 'ADD_NOTE', payload: newNote });
        summaries.push(t('ai.actionCreated', { title: action.title }));
      }
      if (action.type === 'delete_note') {
        if (!noteId) return;
        dispatch({ type: 'DELETE_NOTE', payload: noteId });
        summaries.push(t('ai.actionDeleted'));
      }
    });
    return summaries;
  };

  const activeNote = notes.find(n => n.id === activeNoteId);
  const preset = PROVIDER_PRESETS[aiSettings.provider] || PROVIDER_PRESETS.ollama;
  const isApiProvider = preset.requiresKey;
  const isConfiguredMode = connectionStatus === 'connected' && !!aiSettings.model;
  const providerName = preset.label;
  const isOllamaMode = aiSettings.provider === 'ollama' && isConfiguredMode;
  const isCloudMode = aiSettings.provider !== 'ollama' && isConfiguredMode;
  const isAgentMode = connectionStatus === 'connected';

  const runQuery = useCallback(async (promptText: string, addUserMessage: boolean) => {
    const trimmed = promptText.trim();
    if (!trimmed || isStreaming) return;

    abortRef.current = false;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (addUserMessage) {
      const userMsg = {
        id: Math.random().toString(36).slice(2) + Date.now().toString(36),
        role: 'user' as const,
        content: trimmed,
        timestamp: Date.now(),
        noteContext: activeNoteId ? [activeNoteId] : undefined,
      };
      dispatch({ type: 'ADD_AI_MESSAGE', payload: userMsg });
      setInput('');
    }
    setIsStreaming(true);
    setStreamContent('');
    setStreamThinking('');

    const chatHistory = aiMessages
      .filter(m => !m.isError && m.content.trim())
      .slice(-10)
      .map(m => ({ role: m.role, content: m.content }));

    await askFlintAI(
      trimmed,
      notes,
      activeNoteId,
      openTabs,
      aiSettings,
      chatHistory,
      (chunk) => {
        if (abortRef.current) return;
        setStreamContent(prev => prev + chunk);
      },
      (fullContent, webResults, usedOllama, actions, citations, thinking) => {
        if (abortRef.current) return;
        abortControllerRef.current = null;
        const actionSummaries = actions?.length ? applyAIActions(actions) : [];
        const actionSuffix = actionSummaries.length ? '\n\n' + t('ai.changes', { summary: actionSummaries.join('; ') }) : '';
        const finalBody = (fullContent + actionSuffix).trim();
        const assistantMsg = {
          id: Math.random().toString(36).slice(2) + Date.now().toString(36),
          role: 'assistant' as const,
          content: finalBody || thinking || '',
          thinking: finalBody ? thinking : undefined,
          timestamp: Date.now(),
          webResults: usedOllama ? webResults : undefined,
          citations,
        };
        dispatch({ type: 'ADD_AI_MESSAGE', payload: assistantMsg });
        setIsStreaming(false);
        setStreamContent('');
        setStreamThinking('');
      },
      (err) => {
        if (abortRef.current) return;
        abortControllerRef.current = null;
        const errMsg = {
          id: Math.random().toString(36).slice(2) + Date.now().toString(36),
          role: 'assistant' as const,
          content: `${err}`,
          isError: true,
          timestamp: Date.now(),
        };
        dispatch({ type: 'ADD_AI_MESSAGE', payload: errMsg });
        setIsStreaming(false);
        setStreamContent('');
        setStreamThinking('');
      },
      (thinkingChunk) => {
        if (abortRef.current) return;
        setStreamThinking(prev => prev + thinkingChunk);
      },
      controller.signal,
    );
  }, [isStreaming, notes, activeNoteId, openTabs, aiMessages, aiSettings, dispatch]);

  const sendMessage = useCallback(() => {
    runQuery(input, true);
  }, [input, runQuery]);

  const retryMessage = useCallback((errorIndex: number) => {
    for (let i = errorIndex - 1; i >= 0; i--) {
      if (aiMessages[i].role === 'user') {
        runQuery(aiMessages[i].content, false);
        return;
      }
    }
  }, [aiMessages, runQuery]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const stopGeneration = () => {
    abortRef.current = true;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    if (streamContent || streamThinking) {
      const partial = {
        id: Math.random().toString(36).slice(2) + Date.now().toString(36),
        role: 'assistant' as const,
        content: streamContent ? streamContent + '\n\n' + t('ai.generationStopped') : t('ai.generationStopped'),
        thinking: streamThinking.trim() || undefined,
        timestamp: Date.now(),
      };
      dispatch({ type: 'ADD_AI_MESSAGE', payload: partial });
      setStreamContent('');
      setStreamThinking('');
    }
  };

  return (
    <div style={{
      width: 392, height: '100%', background: 'var(--bg-surface)',
      borderLeft: '1px solid var(--border)', display: 'flex', flexDirection: 'column',
      color: 'var(--text)',
    }}>
      {/* Header */}
      <div style={{
        padding: '10px 14px', borderBottom: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0,
        background: 'var(--bg-elevated)',
      }}>
        <div style={{
          width: 30, height: 30, borderRadius: 8, background: 'var(--bg-deep)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          border: '1px solid var(--border-light)',
        }}>
          <FlintLogo size={16} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{t('ai.title')}</div>
          <div className="flex items-center gap-1" style={{ fontSize: 10, color: isConfiguredMode ? '#5a5' : 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {isConfiguredMode ? <Wifi size={9} /> : <WifiOff size={9} />}
            {isConfiguredMode
              ? `${providerName} - ${aiSettings.model}`
              : connectionStatus === 'checking'
              ? 'Checking connection...'
              : `${providerName} - Disconnected`}
          </div>
        </div>
        <button onClick={runConnectionCheck} title="Refresh connection and models"
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', padding: 4 }}>
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
        </button>
        <button onClick={() => setShowConfig(!showConfig)} title={t('ai.settings')}
          style={{ background: 'none', border: 'none', color: showConfig ? 'var(--text)' : 'var(--text-muted)', cursor: 'pointer', display: 'flex', padding: 4 }}>
          <Settings size={14} />
        </button>
        <button onClick={() => dispatch({ type: 'TOGGLE_AI_CHAT' })} title={t('ai.aiClose')}
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', padding: 4 }}>
          <X size={14} />
        </button>
      </div>

      {/* Memory stats */}
      <div style={{
        padding: '6px 14px', borderBottom: '1px solid var(--border)',
        display: 'flex', gap: 12, background: 'var(--bg-base)', flexShrink: 0,
      }}>
        <div className="flex items-center gap-1" style={{ fontSize: 9, color: 'var(--text-muted)' }}>
          <Brain size={8} /> {memoryStats.notes} {t('ai.notes')}
        </div>
        <div className="flex items-center gap-1" style={{ fontSize: 9, color: 'var(--text-muted)' }}>
          <Network size={8} /> {memoryStats.connections} {t('ai.links')}
        </div>
        <div className="flex items-center gap-1" style={{ fontSize: 9, color: 'var(--text-muted)' }}>
          <Sparkles size={8} /> {memoryStats.tags} {t('ai.tags')}
        </div>
        <div className="flex items-center gap-1" style={{ fontSize: 9, color: aiSettings.internetAccess ? 'var(--accent)' : 'var(--text-muted)' }}>
          <Globe size={8} /> {aiSettings.internetAccess ? t('ai.webOn') : t('ai.webOff')}
        </div>
      </div>

      {/* Context scope selector */}
      <div style={{
        padding: '6px 14px', borderBottom: '1px solid var(--border)',
        background: 'var(--bg-surface)', flexShrink: 0,
      }}>
        <div className="flex items-center justify-between gap-2">
          <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>Context</span>
          <div className="flex items-center gap-1">
            {([
              { id: 'all', label: 'All' },
              { id: 'active', label: 'Active' },
              { id: 'open', label: 'Open' },
              { id: 'selected', label: `Select (${(aiSettings.selectedContextNoteIds || []).length})` },
            ] as { id: ContextScope; label: string }[]).map(opt => {
              const active = (aiSettings.contextScope || 'all') === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => {
                    dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { contextScope: opt.id } });
                    if (opt.id === 'selected') setShowScopePicker(v => !v);
                    else setShowScopePicker(false);
                  }}
                  style={{
                    padding: '2px 7px',
                    fontSize: 10,
                    borderRadius: 4,
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                    background: active ? 'var(--bg-elevated)' : 'var(--bg-deep)',
                    color: active ? 'var(--text)' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
        {showScopePicker && (aiSettings.contextScope || 'all') === 'selected' && (
          <div style={{
            marginTop: 6,
            maxHeight: 120,
            overflowY: 'auto',
            background: 'var(--bg-deep)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: 6,
          }}>
            {notes.length === 0 ? (
              <div style={{ fontSize: 10, color: 'var(--text-dim)' }}>No notes in vault</div>
            ) : (
              notes.map(n => {
                const selectedIds = aiSettings.selectedContextNoteIds || [];
                const checked = selectedIds.includes(n.id);
                return (
                  <label key={n.id} className="flex items-center gap-2 cursor-pointer" style={{ padding: '2px 4px', fontSize: 11, color: 'var(--text-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const next = checked
                          ? selectedIds.filter(id => id !== n.id)
                          : [...selectedIds, n.id];
                        dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { selectedContextNoteIds: next } });
                      }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.title}</span>
                  </label>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Config panel */}
      {showConfig && (
        <div style={{ padding: 12, borderBottom: '1px solid var(--border)', background: 'var(--bg-base)', flexShrink: 0 }}>
          <div style={{ fontSize: 10, color: connectionStatus === 'connected' ? '#5a5' : 'var(--text-secondary)', marginBottom: 8, padding: '5px 8px', background: 'var(--bg-deep)', borderRadius: 4, border: '1px solid var(--border)' }}>
            {connectionStatus === 'connected'
              ? `Connected to ${providerName} (${models.length} models)`
              : connectionError || `Disconnected from ${providerName}`}
          </div>
          <ConfigField label={t('ai.provider')}>
            <ThemedSelect
              value={aiSettings.provider}
              ariaLabel={t('ai.provider')}
              fontSize={11}
              onChange={val => {
                const next = val as AIProvider;
                dispatch({
                  type: 'UPDATE_AI_SETTINGS',
                  payload: { provider: next, apiBaseUrl: PROVIDER_PRESETS[next].defaultBaseUrl, model: '' },
                });
              }}
              options={(Object.keys(PROVIDER_PRESETS) as AIProvider[]).map(key => ({
                value: key,
                label: PROVIDER_PRESETS[key].label,
              }))}
            />
          </ConfigField>
          {aiSettings.provider === 'ollama' && (
            <ConfigField label={t('ai.ollamaUrl')}>
              <input type="text" value={aiSettings.ollamaUrl}
                onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { ollamaUrl: e.target.value } })}
                style={{ ...inputStyle, fontSize: 11 }} />
            </ConfigField>
          )}
          {isApiProvider && (
            <ConfigField label={t('ai.apiKey')}>
              <input type="password" value={aiSettings.apiKey}
                onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { apiKey: e.target.value } })}
                placeholder={aiSettings.provider === 'openai' ? 'sk-...' : aiSettings.provider === 'gemini' ? 'AIza...' : aiSettings.provider === 'openrouter' ? 'sk-or-...' : aiSettings.provider === 'nvidia-nim' ? 'nvapi-...' : t('ai.providerApiKeyPlaceholder')}
                style={{ ...inputStyle, fontSize: 11 }} />
            </ConfigField>
          )}
          {(preset.needsBaseUrl || aiSettings.provider === 'openrouter' || aiSettings.provider === 'nvidia-nim' || aiSettings.provider === 'openai') && (
            <ConfigField label={t('ai.apiBase')}>
              <input type="text" value={aiSettings.apiBaseUrl || preset.defaultBaseUrl}
                onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { apiBaseUrl: e.target.value } })}
                placeholder={preset.defaultBaseUrl || 'https://api.provider.com/v1'}
                style={{ ...inputStyle, fontSize: 11 }} />
            </ConfigField>
          )}
          <ConfigField label={t('ai.model')}>
            {models.length > 0 ? (
              <ThemedSelect
                value={aiSettings.model}
                ariaLabel={t('ai.model')}
                fontSize={11}
                onChange={val => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: val } })}
                options={models.map(m => ({ value: m, label: m }))}
              />
            ) : (
              <input type="text" value={aiSettings.model}
                onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: e.target.value } })}
                placeholder={t('common.noModelsFound')}
                style={{ ...inputStyle, fontSize: 11 }} />
            )}
          </ConfigField>
          <ConfigField label={t('ai.context')}>
            <input type="range" min={2} max={20} value={aiSettings.maxContextNotes}
              onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { maxContextNotes: parseInt(e.target.value) } })}
              style={{ flex: 1, accentColor: 'var(--accent)' }} />
            <span style={{ fontSize: 10, color: 'var(--text-muted)', width: 20, textAlign: 'right' }}>{aiSettings.maxContextNotes}</span>
          </ConfigField>
          <ConfigField label={t('ai.temperature')}>
            <input type="range" min={0} max={200} value={Math.round(aiSettings.temperature * 100)}
              onChange={e => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { temperature: parseInt(e.target.value) / 100 } })}
              style={{ flex: 1, accentColor: 'var(--accent)' }} />
            <span style={{ fontSize: 10, color: 'var(--text-muted)', width: 30, textAlign: 'right' }}>{aiSettings.temperature.toFixed(2)}</span>
          </ConfigField>
          <ConfigField label={t('ai.internet')}>
            <div onClick={() => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { internetAccess: !aiSettings.internetAccess } })}
              style={{
                width: 36, height: 20, borderRadius: 10, cursor: 'pointer',
                background: aiSettings.internetAccess ? 'var(--accent)' : 'var(--bg-deep)', position: 'relative',
                transition: 'background 0.2s', border: `1px solid ${aiSettings.internetAccess ? 'var(--accent)' : 'var(--border)'}`,
              }}>
              <div style={{
                width: 14, height: 14, borderRadius: 7, background: aiSettings.internetAccess ? '#ffffff' : 'var(--text-muted)',
                position: 'absolute', top: 2, left: aiSettings.internetAccess ? 18 : 2,
                transition: 'all 0.2s',
              }} />
            </div>
            <span style={{ fontSize: 10, color: aiSettings.internetAccess ? 'var(--accent)' : 'var(--text-muted)' }}>
              {aiSettings.internetAccess ? t('ai.enabled') : t('ai.disabled')}
            </span>
          </ConfigField>
        </div>
      )}

      {/* Context preview */}
      {contextPreview && (
        <div style={{ padding: 10, borderBottom: '1px solid var(--border)', background: 'var(--bg-deep)', maxHeight: 200, overflowY: 'auto', flexShrink: 0 }}>
          <div className="flex items-center justify-between" style={{ marginBottom: 6 }}>
            <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-secondary)' }}>
              <Brain size={10} style={{ display: 'inline', marginRight: 4 }} />
              {t('ai.aiMemory', { chars: contextPreview.length.toLocaleString() })}
            </span>
            <button onClick={() => setContextPreview(null)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
              <X size={10} />
            </button>
          </div>
          <pre style={{ fontSize: 9, color: 'var(--text-muted)', whiteSpace: 'pre-wrap', lineHeight: 1.4, fontFamily: 'monospace' }}>
            {contextPreview}
          </pre>
        </div>
      )}

      {/* Messages */}
      <div ref={messagesContainerRef} onScroll={handleMessagesScroll} style={{ flex: 1, overflowY: 'auto', padding: '10px 14px', overscrollBehavior: 'contain' }} className="flint-scrollbar">
        {aiMessages.length === 0 && !isStreaming && (
          <div style={{ textAlign: 'center', padding: '24px 10px' }}>
            <div style={{
              width: 48, height: 48, borderRadius: 14, background: 'var(--bg-elevated)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              margin: '0 auto 14px', border: '1px solid var(--border-light)',
            }}>
              <FlintLogo size={24} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>{t('ai.title')}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.6, maxWidth: 260, margin: '0 auto 4px' }}>
              {isOllamaMode
                ? t('ai.emptyOllama', { model: aiSettings.model, count: notes.length })
                : isCloudMode
                ? t('ai.emptyCloud', { provider: providerName, count: notes.length })
                : isAgentMode
                ? isApiProvider
                  ? t('ai.emptyAgentApi', { provider: providerName })
                  : t('ai.emptyAgentNoModel')
                : t('ai.emptyBrowser')}
            </div>
            <div className="flex items-center justify-center gap-3" style={{ fontSize: 9, color: 'var(--text-dim)', marginBottom: 16 }}>
              <span>{memoryStats.notes} {t('ai.notes')}</span>
              <span>{memoryStats.connections} {t('ai.links')}</span>
              {aiSettings.internetAccess && <span>{t('common.web')}</span>}
            </div>
            {activeNote && (
              <div style={{
                fontSize: 10, color: 'var(--text-secondary)', padding: '6px 10px',
                background: 'var(--bg-base)', borderRadius: 6,
                border: '1px solid var(--border)', marginBottom: 12,
              }}>
                {t('ai.activeNote', { title: activeNote.title })}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {[
                t('ai.promptListNotes'),
                t('ai.promptConnections'),
                t('ai.promptTopics'),
                t('ai.promptSummarize'),
                t('ai.promptHelp'),
              ].map(q => (
                <button key={q} onClick={() => { setInput(q); inputRef.current?.focus(); }}
                  style={{
                    padding: '8px 12px', background: 'var(--bg-base)', border: '1px solid var(--border)',
                    borderRadius: 6, color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 11, textAlign: 'left',
                    transition: 'all 0.15s',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text)'; e.currentTarget.style.borderColor = 'var(--border-light)'; }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'var(--bg-base)'; e.currentTarget.style.color = 'var(--text-secondary)'; e.currentTarget.style.borderColor = 'var(--border)'; }}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {aiMessages.map((msg, msgIndex) => (
          <div key={msg.id} style={{ marginBottom: 14 }}>
            <div className="flex items-center gap-2" style={{ marginBottom: 4 }}>
              {msg.role === 'user' ? (
                <div style={{ width: 18, height: 18, borderRadius: 4, background: 'var(--bg-elevated)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <User size={10} style={{ color: 'var(--text-secondary)' }} />
                </div>
              ) : (
                <div style={{ width: 18, height: 18, borderRadius: 4, background: 'var(--bg-elevated)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {msg.isError ? <AlertCircle size={10} style={{ color: '#e06c75' }} /> : <FlintLogo size={10} />}
                </div>
              )}
              <span style={{ fontSize: 10, color: msg.isError ? '#e06c75' : 'var(--text-secondary)', fontWeight: 500 }}>
                {msg.role === 'user' ? t('ai.you') : msg.isError ? 'Error' : t('ai.title')}
              </span>
              <span style={{ fontSize: 9, color: 'var(--text-dim)' }}>
                {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
              {msg.webResults && (
                <span className="flex items-center gap-1" style={{ fontSize: 9, color: 'var(--accent)' }}>
                  <Globe size={8} /> {t('ai.webBadge')}
                </span>
              )}
            </div>
            <div style={{
              padding: '10px 14px', borderRadius: 8, fontSize: 12, lineHeight: 1.7,
              background: msg.isError
                ? 'rgba(224, 108, 117, 0.08)'
                : msg.role === 'user'
                ? 'var(--bg-elevated)'
                : 'var(--bg-base)',
              border: msg.isError
                ? '1px solid rgba(224, 108, 117, 0.35)'
                : '1px solid var(--border)',
              color: msg.isError ? '#e06c75' : 'var(--text)',
            }}>
              {msg.role === 'assistant' && msg.thinking && (
                <ThinkingBlock text={msg.thinking} />
              )}
              <MessageContent text={msg.content} />
              {msg.isError && (
                <button
                  onClick={() => retryMessage(msgIndex)}
                  disabled={isStreaming}
                  className="flex items-center gap-1 cursor-pointer"
                  style={{
                    marginTop: 8,
                    padding: '3px 9px',
                    borderRadius: 4,
                    background: 'var(--bg-surface)',
                    border: '1px solid rgba(224, 108, 117, 0.4)',
                    color: 'var(--text)',
                    fontSize: 10,
                  }}
                >
                  <RotateCcw size={10} />
                  <span>Retry</span>
                </button>
              )}
              {msg.role === 'assistant' && msg.citations && msg.citations.length > 0 && (
                <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 9, color: 'var(--text-muted)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Sources
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {msg.citations.map(c => (
                      <button
                        key={c.noteId}
                        onClick={() => dispatch({ type: 'OPEN_TAB', payload: c.noteId })}
                        title={c.snippet}
                        className="flex items-center gap-1 cursor-pointer"
                        style={{
                          padding: '2px 7px',
                          borderRadius: 4,
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-light)',
                          color: 'var(--text-secondary)',
                          fontSize: 10,
                        }}
                        onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--accent)'; e.currentTarget.style.color = 'var(--text)'; }}
                        onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-light)'; e.currentTarget.style.color = 'var(--text-secondary)'; }}
                      >
                        <BookOpen size={9} />
                        <span>{c.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ))}

        {isStreaming && (streamContent || streamThinking) && (
          <div style={{ marginBottom: 14 }}>
            <div className="flex items-center gap-2" style={{ marginBottom: 4 }}>
              <div style={{ width: 18, height: 18, borderRadius: 4, background: 'var(--bg-elevated)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <FlintLogo size={10} />
              </div>
              <span style={{ fontSize: 10, color: 'var(--text-secondary)', fontWeight: 500 }}>{t('ai.title')}</span>
              <Loader2 size={9} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
            </div>
            <div style={{
              padding: '10px 14px', borderRadius: 8, fontSize: 12, lineHeight: 1.7,
              background: 'var(--bg-base)', border: '1px solid var(--border)', color: 'var(--text)',
            }}>
              {streamThinking && <ThinkingBlock text={streamThinking} isLive={!streamContent} />}
              {streamContent && <MessageContent text={streamContent} />}
              <span style={{ display: 'inline-block', width: 6, height: 14, background: 'var(--accent)', marginLeft: 2, animation: 'blink 1s infinite', verticalAlign: 'text-bottom' }} />
            </div>
          </div>
        )}

        {isStreaming && !streamContent && !streamThinking && (
          <div style={{ marginBottom: 14 }}>
            <div className="flex items-center gap-2" style={{ marginBottom: 4 }}>
              <div style={{ width: 18, height: 18, borderRadius: 4, background: 'var(--bg-elevated)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <FlintLogo size={10} />
              </div>
              <span style={{ fontSize: 10, color: 'var(--text-secondary)', fontWeight: 500 }}>{t('ai.title')}</span>
            </div>
            <div style={{ padding: '10px 14px', borderRadius: 8, background: 'var(--bg-base)', border: '1px solid var(--border)' }}>
              <div className="flex items-center gap-3">
                <Loader2 size={12} className="animate-spin" style={{ color: 'var(--accent)' }} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  <Zap size={9} style={{ display: 'inline', marginRight: 4 }} />
                  {isOllamaMode
                    ? t('ai.thinkingModel', { model: aiSettings.model })
                    : isCloudMode
                    ? t('ai.thinkingProvider', { provider: providerName })
                    : isAgentMode
                    ? t('ai.processingAgent')
                    : t('ai.searchingNotes', { count: memoryStats.notes })}
                </span>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Active note indicator */}
      <div style={{ padding: '5px 14px', borderTop: '1px solid var(--border)', flexShrink: 0, background: 'var(--bg-base)' }}>
        <div style={{ fontSize: 9, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
          {activeNote && (
            <span className="flex items-center gap-1">
              <BookOpen size={8} /> {activeNote.title}
            </span>
          )}
          {aiSettings.internetAccess && (
            <span className="flex items-center gap-1" style={{ color: 'var(--accent)' }}>
              <Globe size={8} /> {t('ai.internetOn')}
            </span>
          )}
        </div>
      </div>

      {/* Input area - ALWAYS enabled */}
      <div style={{ padding: '10px 14px', borderTop: '1px solid var(--border)', flexShrink: 0, background: 'var(--bg-surface)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {models.length > 0 ? (
              <ThemedSelect
                value={aiSettings.model}
                ariaLabel={t('ai.model')}
                fontSize={10}
                onChange={val => dispatch({ type: 'UPDATE_AI_SETTINGS', payload: { model: val } })}
                options={models.map(m => ({ value: m, label: m }))}
              />
            ) : (
              <button
                onClick={() => setShowConfig(true)}
                className="flex items-center gap-1 cursor-pointer"
                style={{
                  background: 'var(--bg-deep)',
                  border: '1px solid var(--border)',
                  borderRadius: 4,
                  padding: '4px 8px',
                  fontSize: 10,
                  color: 'var(--text-muted)',
                  maxWidth: '100%',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                <span>{aiSettings.model || 'Select model...'}</span>
              </button>
            )}
          </div>
          <span style={{ fontSize: 9, color: 'var(--text-dim)', flexShrink: 0 }}>
            {providerName}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isOllamaMode
                ? t('ai.placeholderOllama')
                : isCloudMode
                ? t('ai.placeholderCloud', { provider: providerName })
                : `Configure ${providerName} in Settings to chat...`
            }
            rows={2}
            style={{
              flex: 1, background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 6,
              padding: '8px 10px', color: 'var(--text)', fontSize: 12, resize: 'none',
              outline: 'none', fontFamily: 'inherit', lineHeight: 1.4,
            }}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {isStreaming ? (
              <button onClick={stopGeneration} title={t('ai.stop')}
                style={{ ...sendBtnStyle, background: 'rgba(224, 108, 117, 0.14)', borderColor: 'rgba(224, 108, 117, 0.4)', color: '#e06c75' }}>
                <Square size={11} />
              </button>
            ) : (
              <button onClick={sendMessage} title={t('ai.send')}
                disabled={!input.trim()}
                style={{
                  ...sendBtnStyle,
                  opacity: !input.trim() ? 0.35 : 1,
                  cursor: !input.trim() ? 'not-allowed' : 'pointer',
                }}>
                <Send size={14} />
              </button>
            )}
            <button onClick={() => dispatch({ type: 'CLEAR_AI_MESSAGES' })} title={t('ai.clearChat')}
              style={{ ...sendBtnStyle, color: 'var(--text-muted)' }}>
              <Trash2 size={12} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ThinkingBlock({ text, isLive = false }: { text: string; isLive?: boolean }) {
  const [open, setOpen] = useState(isLive);
  return (
    <div style={{
      marginBottom: 8,
      borderRadius: 6,
      border: '1px solid var(--border)',
      background: 'var(--bg-deep)',
      overflow: 'hidden',
    }}>
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-1.5 cursor-pointer"
        style={{
          width: '100%',
          padding: '5px 8px',
          background: 'none',
          border: 'none',
          color: 'var(--text-muted)',
          fontSize: 10,
          textAlign: 'left',
        }}
      >
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span>{isLive ? 'Thinking...' : 'Thinking'}</span>
      </button>
      {open && (
        <div style={{
          padding: '6px 10px 8px',
          borderTop: '1px solid var(--border)',
          fontSize: 11,
          lineHeight: 1.5,
          color: 'var(--text-muted)',
          whiteSpace: 'pre-wrap',
          maxHeight: 220,
          overflowY: 'auto',
        }}>
          {text}
        </div>
      )}
    </div>
  );
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div style={{
      margin: '8px 0',
      borderRadius: 6,
      border: '1px solid var(--border)',
      background: 'var(--bg-deep)',
      overflow: 'hidden',
    }}>
      <div className="flex items-center justify-between" style={{
        padding: '4px 8px',
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-surface)',
        fontSize: 10,
        color: 'var(--text-muted)',
      }}>
        <span>{language || 'code'}</span>
        <button
          onClick={handleCopy}
          className="flex items-center gap-1 cursor-pointer"
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: 10 }}
        >
          {copied ? <Check size={10} /> : <Copy size={10} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre style={{
        margin: 0,
        padding: '8px 10px',
        overflowX: 'auto',
        fontSize: 11,
        lineHeight: 1.5,
        fontFamily: 'monospace',
        color: 'var(--text-secondary)',
      }}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MessageContent({ text }: { text: string }) {
  const blocks: Array<{ type: 'text' | 'code'; content: string; language?: string }> = [];
  const lines = text.split('\n');
  let inCode = false;
  let codeLang = '';
  let codeLines: string[] = [];
  let textLines: string[] = [];

  const flushText = () => {
    if (textLines.length > 0) {
      blocks.push({ type: 'text', content: textLines.join('\n') });
      textLines = [];
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (!inCode) {
        flushText();
        inCode = true;
        codeLang = line.trim().slice(3).trim();
        codeLines = [];
      } else {
        blocks.push({ type: 'code', language: codeLang, content: codeLines.join('\n') });
        inCode = false;
        codeLang = '';
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
    } else {
      textLines.push(line);
    }
  }
  if (inCode && codeLines.length > 0) {
    blocks.push({ type: 'code', language: codeLang, content: codeLines.join('\n') });
  }
  flushText();

  return (
    <>
      {blocks.map((block, bIdx) => {
        if (block.type === 'code') {
          return <CodeBlock key={bIdx} language={block.language || ''} code={block.content} />;
        }
        return (
          <div key={bIdx}>
            {block.content.split('\n').map((line, i) => {
              if (line.startsWith('### ')) return <div key={i} style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginTop: 6 }}>{line.slice(4)}</div>;
              if (line.startsWith('## ')) return <div key={i} style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginTop: 8 }}>{line.slice(3)}</div>;
              if (line.startsWith('# ')) return <div key={i} style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)', marginTop: 8 }}>{line.slice(2)}</div>;
              const boldParsed = line.replace(/\*\*(.+?)\*\*/g, '<<BOLD>>$1<</BOLD>>');
              const codeParsed = boldParsed.replace(/`(.+?)`/g, '<<CODE>>$1<</CODE>>');
              const linkParsed = codeParsed.replace(/\[\[(.+?)\]\]/g, '<<LINK>>$1<</LINK>>');
              if (linkParsed.startsWith('- ') || linkParsed.startsWith('* ')) {
                return <div key={i} style={{ paddingLeft: 10 }}>- <RichText text={linkParsed.slice(2)} /></div>;
              }
              const numMatch = linkParsed.match(/^(\d+)\.\s/);
              if (numMatch) {
                return <div key={i} style={{ paddingLeft: 10 }}><RichText text={linkParsed} /></div>;
              }
              if (!line.trim()) return <div key={i} style={{ height: 6 }} />;
              return <div key={i}><RichText text={linkParsed} /></div>;
            })}
          </div>
        );
      })}
    </>
  );
}

function RichText({ text }: { text: string }) {
  const parts = text.split(/(<<BOLD>>.*?<<\/BOLD>>|<<CODE>>.*?<<\/CODE>>|<<LINK>>.*?<<\/LINK>>)/g);
  return (
    <span>
      {parts.map((part, i) => {
        if (part.startsWith('<<BOLD>>')) {
          return <strong key={i} style={{ color: 'var(--text)', fontWeight: 600 }}>{part.replace(/<<BOLD>>|<\/BOLD>>/g, '')}</strong>;
        }
        if (part.startsWith('<<CODE>>')) {
          return <code key={i} style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', padding: '1px 4px', borderRadius: 3, fontSize: 11, color: 'var(--text-secondary)' }}>{part.replace(/<<CODE>>|<\/CODE>>/g, '')}</code>;
        }
        if (part.startsWith('<<LINK>>')) {
          return <span key={i} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{part.replace(/<<LINK>>|<\/LINK>>/g, '')}</span>;
        }
        return <span key={i}>{part}</span>;
      })}
    </span>
  );
}

function ConfigField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
      <span style={{ fontSize: 10, color: 'var(--text-secondary)', width: 70, flexShrink: 0 }}>{label}</span>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}>{children}</div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  width: '100%', background: 'var(--bg-deep)', border: '1px solid var(--border)',
  borderRadius: 4, padding: '5px 8px', color: 'var(--text)', outline: 'none',
  fontFamily: 'inherit',
};

const sendBtnStyle: React.CSSProperties = {
  width: 32, height: 32, borderRadius: 6, background: 'var(--bg-elevated)',
  border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  transition: 'all 0.15s', flexShrink: 0,
};
