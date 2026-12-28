import type { Note, AIAction, AISettings, AIProvider, ChatCitation } from '../types';
import { Channel, invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { filterNotesByScope, retrieveRagContext } from './rag';

const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';

export const PROVIDER_PRESETS: Record<AIProvider, {
  label: string;
  defaultBaseUrl: string;
  requiresKey: boolean;
  needsBaseUrl: boolean;
}> = {
  ollama: { label: 'Ollama (Local)', defaultBaseUrl: DEFAULT_OLLAMA, requiresKey: false, needsBaseUrl: false },
  openrouter: { label: 'OpenRouter', defaultBaseUrl: 'https://openrouter.ai/api/v1', requiresKey: true, needsBaseUrl: false },
  'nvidia-nim': { label: 'NVIDIA NIM', defaultBaseUrl: 'https://integrate.api.nvidia.com/v1', requiresKey: true, needsBaseUrl: false },
  openai: { label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', requiresKey: true, needsBaseUrl: false },
  gemini: { label: 'Google Gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', requiresKey: true, needsBaseUrl: false },
  'openai-compatible': { label: 'OpenAI-Compatible API', defaultBaseUrl: '', requiresKey: true, needsBaseUrl: true },
};

export function resolveProviderBaseUrl(settings: AISettings): string {
  const custom = (settings.apiBaseUrl || '').trim().replace(/\/+$/, '');
  if (custom) return custom;
  return PROVIDER_PRESETS[settings.provider]?.defaultBaseUrl || '';
}

export async function fetchProviderModels(settings: AISettings): Promise<{ models: string[]; error?: string }> {
  const provider = settings.provider;
  if (provider === 'ollama') {
    const models = await fetchOllamaModels(settings.ollamaUrl);
    if (models.length === 0) {
      const status = await checkOllamaStatus(settings.ollamaUrl);
      if (status === 'disconnected') {
        return { models: [], error: `Cannot connect to Ollama at ${settings.ollamaUrl || DEFAULT_OLLAMA}` };
      }
    }
    return { models };
  }

  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    return { models: [], error: 'API key is required' };
  }

  const baseUrl = resolveProviderBaseUrl(settings);
  if (!baseUrl && provider === 'openai-compatible') {
    return { models: [], error: 'API base URL is required' };
  }

  if (isTauri()) {
    try {
      const models = await invoke<string[]>('ai_models', {
        provider,
        ollamaUrl: settings.ollamaUrl || DEFAULT_OLLAMA,
        apiKey,
        apiBaseUrl: baseUrl,
      });
      return { models };
    } catch (err) {
      return { models: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  try {
    if (provider === 'gemini') {
      const res = await Promise.race([
        fetch('https://generativelanguage.googleapis.com/v1beta/models', {
          headers: { 'x-goog-api-key': apiKey },
        }),
        timeout(10000),
      ]) as Response;
      if (!res.ok) return { models: [], error: `Gemini API error (${res.status})` };
      const data = await res.json();
      const models = ((data.models || []) as Array<{ name?: string; supportedGenerationMethods?: string[] }>)
        .filter(m => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map(m => (m.name || '').replace(/^models\//, ''))
        .filter(Boolean)
        .sort();
      return { models };
    }

    const modelsUrl = baseUrl.endsWith('/chat/completions')
      ? `${baseUrl.replace(/\/chat\/completions$/, '')}/models`
      : `${baseUrl}/models`;

    const res = await Promise.race([
      fetch(modelsUrl, {
        headers: { Authorization: `Bearer ${apiKey}` },
      }),
      timeout(10000),
    ]) as Response;

    if (!res.ok) return { models: [], error: `Provider returned HTTP ${res.status}` };
    const data = await res.json();
    const models = ((data.data || []) as Array<{ id?: string }>)
      .map(m => m.id || '')
      .filter(Boolean)
      .sort();
    return { models };
  } catch (err) {
    return { models: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export async function testProviderConnection(settings: AISettings): Promise<{ connected: boolean; models: string[]; error?: string }> {
  if (settings.provider === 'ollama') {
    const status = await checkOllamaStatus(settings.ollamaUrl);
    if (status !== 'connected') {
      return { connected: false, models: [], error: `Cannot connect to Ollama at ${settings.ollamaUrl || DEFAULT_OLLAMA}` };
    }
    const models = await fetchOllamaModels(settings.ollamaUrl);
    return { connected: true, models };
  }

  const res = await fetchProviderModels(settings);
  return {
    connected: !res.error && res.models.length > 0,
    models: res.models,
    error: res.error,
  };
}

function timeout(ms: number) {
  return new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('timeout')), ms)
  );
}

// Status Checks

export async function checkOllamaStatus(url: string): Promise<'connected' | 'disconnected'> {
  if (isTauri()) {
    try {
      const res = await invoke<{ status: string }>('ai_status', {
        ollamaUrl: url || DEFAULT_OLLAMA,
      });
      return res.status === 'connected' ? 'connected' : 'disconnected';
    } catch {
      return 'disconnected';
    }
  }

  try {
    const ollamaUrl = (url || DEFAULT_OLLAMA).replace(/\/+$/, '');
    const res = await Promise.race([
      fetch(`${ollamaUrl}/api/tags`, { method: 'GET' }),
      timeout(3000),
    ]);
    return (res as Response).ok ? 'connected' : 'disconnected';
  } catch {
    return 'disconnected';
  }
}

export async function fetchOllamaModels(url: string): Promise<string[]> {
  if (isTauri()) {
    try {
      return await invoke<string[]>('ai_models', {
        provider: 'ollama',
        ollamaUrl: url || DEFAULT_OLLAMA,
      });
    } catch {
      return [];
    }
  }

  try {
    const ollamaUrl = (url || DEFAULT_OLLAMA).replace(/\/+$/, '');
    const res = await Promise.race([
      fetch(`${ollamaUrl}/api/tags`),
      timeout(3000),
    ]);
    if ((res as Response).ok) {
      const data = await (res as Response).json();
      return (data.models || []).map((m: { name: string }) => m.name);
    }
  } catch { /* ollama not running */ }

  return [];
}

export async function checkAgentStatus(): Promise<boolean> {
  return true;
}

// ── Memory Context Preview ─────────────────────────────────

export function buildMemoryContext(
  notes: Note[],
  activeNoteId: string | null,
  query: string,
  maxNotes: number,
  openNoteIds: string[] = [],
): string {
  if (!notes.length) return 'No notes available.';

  const queryTokens = query.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) || [];
  const lines: string[] = [];
  lines.push(`Vault: ${notes.length} notes`);
  if (openNoteIds.length) {
    const openTitles = openNoteIds
      .map(id => notes.find(note => note.id === id)?.title)
      .filter(Boolean)
      .slice(0, 8);
    if (openTitles.length) lines.push(`Open notes: ${openTitles.join(', ')}`);
  }

  const connections: string[] = [];
  const noteTitleMap = new Map(notes.map(n => [n.title.toLowerCase(), n.title]));

  notes.forEach(n => {
    const matches = n.content.matchAll(/\[\[([^\]|]+?)(?:\|[^\]]+)?\]\]/g);
    for (const m of matches) {
      const targetTitle = noteTitleMap.get(m[1].toLowerCase());
      if (targetTitle && targetTitle !== n.title) {
        connections.push(`"${n.title}" → "${targetTitle}"`);
      }
    }
  });

  if (connections.length > 0) {
    lines.push(`\n${connections.length} connections:`);
    connections.slice(0, 18).forEach(c => lines.push(`  ${c}`));
  }

  const ranked = [...notes]
    .map(note => {
      const content = `${note.title}\n${note.content}`.toLowerCase();
      const title = note.title.toLowerCase();
      let score = note.id === activeNoteId ? 8 : 0;
      score += openNoteIds.includes(note.id) ? 5 : 0;
      queryTokens.forEach(token => {
        if (title.includes(token)) score += 6;
        if (content.includes(token)) score += 3;
      });
      score += Math.min((note.content.match(/\[\[/g) || []).length, 6);
      return { note, score };
    })
    .sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt)
    .slice(0, Math.max(3, maxNotes));

  lines.push('\nRelevant note memory:');
  ranked.forEach(({ note }) => {
    const summary = note.content
      .split('\n')
      .map(line => line.trim())
      .find(line => line && !line.startsWith('#')) || note.content.slice(0, 140);
    lines.push(`- ${note.id === activeNoteId ? '[active] ' : ''}${note.title}: ${summary.slice(0, 180)}`);
  });

  lines.push(`\nQuery: "${query}"`);
  return lines.join('\n');
}

// Main Chat Function - 3-Level Fallback

export async function askFlintAI(
  userQuery: string,
  notes: Note[],
  activeNoteId: string | null,
  openNoteIds: string[],
  settings: AISettings,
  chatHistory: { role: string; content: string }[],
  onChunk: (chunk: string) => void,
  onDone: (fullContent: string, webResults?: string, usedOllama?: boolean, actions?: AIAction[], citations?: ChatCitation[]) => void,
  onError: (err: string) => void,
): Promise<void> {

  const scopedNotes = filterNotesByScope(
    notes,
    settings.contextScope || 'all',
    activeNoteId,
    openNoteIds,
    settings.selectedContextNoteIds || [],
  );

  const rag = retrieveRagContext(
    scopedNotes,
    userQuery,
    activeNoteId,
    openNoteIds,
    settings.maxContextNotes,
  );

  const notesData = scopedNotes.map(n => ({
    id: n.id,
    title: n.title,
    content: n.content,
  }));

  const body = {
    query: userQuery,
    notes: notesData,
    activeNoteId,
    settings: {
      provider: settings.provider,
      model: settings.model,
      ollamaUrl: settings.ollamaUrl || DEFAULT_OLLAMA,
      apiKey: settings.apiKey,
      apiBaseUrl: settings.apiBaseUrl,
      maxOutputTokens: settings.maxOutputTokens,
      temperature: settings.temperature,
      maxContextNotes: settings.maxContextNotes,
      internetAccess: settings.internetAccess,
      systemPrompt: settings.systemPrompt,
    },
    history: chatHistory,
    openNoteIds,
  };

  let fullContent = '';

  // ── Level 0: Native Rust AI inside Tauri ───────────────
  if (isTauri()) {
    try {
      let streamedAny = false;
      const onEvent = new Channel<{ event: string; data?: { content?: string } }>();
      onEvent.onmessage = (msg) => {
        if (msg.event === 'chunk' && msg.data?.content) {
          streamedAny = true;
          fullContent += msg.data.content;
          onChunk(msg.data.content);
        }
      };

      const res = await invoke<{
        content: string;
        usedOllama: boolean;
        actions?: AIAction[];
        error?: string;
      }>('ai_chat', { request: body, onEvent });

      if (res.error && !res.content && !streamedAny) {
        onError(res.error);
        return;
      }

      const text = res.content || fullContent;
      if (!streamedAny && text) {
        fullContent = text;
        onChunk(text);
      }
      onDone(text, undefined, res.usedOllama, res.actions, rag.citations);
      return;
    } catch (tauriErr) {
      const msg = tauriErr instanceof Error ? tauriErr.message : String(tauriErr);
      onError(msg);
      return;
    }
  }

  // Direct Ollama in browser mode
  if (settings.provider === 'ollama') {
    const ollamaUrl = (settings.ollamaUrl || DEFAULT_OLLAMA).replace(/\/+$/, '');
    let selectedModel = settings.model.trim();
    if (!selectedModel) {
      const available = await fetchOllamaModels(ollamaUrl);
      if (available.length > 0) {
        selectedModel = available[0];
      } else {
        onError(`Cannot connect to Ollama at ${ollamaUrl} or no models are installed. Run "ollama serve" and pull a model (e.g. "ollama pull llama3.2").`);
        return;
      }
    }

    try {
      const systemContent = `${settings.systemPrompt}\n\n${rag.contextText}`;

      const messages = [
        { role: 'system', content: systemContent },
        ...chatHistory.filter(h => h.content.trim()).slice(-8).map(h => ({ role: h.role, content: h.content })),
        { role: 'user', content: userQuery },
      ];

      const response = await Promise.race([
        fetch(`${ollamaUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: selectedModel,
            messages,
            stream: true,
            options: {
              temperature: settings.temperature,
              num_ctx: 8192,
              num_predict: settings.maxOutputTokens || 512,
            },
          }),
        }),
        timeout(120000),
      ]) as Response;

      if (!response.ok) {
        const errData = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
        throw new Error(errData.error || `Ollama error ${response.status}`);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('No response stream from Ollama');

      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });
        const lines = text.split('\n').filter(l => l.trim());

        for (const line of lines) {
          try {
            const data = JSON.parse(line);
            const content = data.message?.content || '';
            if (content) {
              fullContent += content;
              onChunk(content);
            }
            if (data.done) {
              onDone(fullContent, undefined, true, undefined, rag.citations);
              return;
            }
          } catch { /* skip partial JSON line */ }
        }
      }

      if (fullContent) {
        onDone(fullContent, undefined, true, undefined, rag.citations);
        return;
      }
      throw new Error('Empty response from Ollama');
    } catch (ollamaErr) {
      const msg = ollamaErr instanceof Error ? ollamaErr.message : String(ollamaErr);
      if (msg.toLowerCase().includes('not found')) {
        onError(`Model "${selectedModel}" not found. Run: ollama pull ${selectedModel}`);
        return;
      }
      onError(`Ollama request failed (${ollamaUrl}): ${msg}`);
      return;
    }
  }

  // Direct External API in browser mode
  if (
    settings.provider === 'openrouter' ||
    settings.provider === 'nvidia-nim' ||
    settings.provider === 'openai' ||
    settings.provider === 'openai-compatible'
  ) {
    const apiKey = (settings.apiKey || '').trim();
    if (!apiKey) {
      onError(`API key is required for ${PROVIDER_PRESETS[settings.provider].label}.`);
      return;
    }
    const model = settings.model.trim();
    if (!model) {
      onError(`Please select a model for ${PROVIDER_PRESETS[settings.provider].label}.`);
      return;
    }
    const baseUrl = resolveProviderBaseUrl(settings);
    if (!baseUrl) {
      onError('API base URL is required for OpenAI-Compatible provider.');
      return;
    }
    const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;

    try {
      const systemContent = `${settings.systemPrompt}\n\n${rag.contextText}`;
      const messages = [
        { role: 'system', content: systemContent },
        ...chatHistory.filter(h => h.content.trim()).slice(-8).map(h => ({ role: h.role, content: h.content })),
        { role: 'user', content: userQuery },
      ];

      const response = await Promise.race([
        fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            temperature: settings.temperature,
            max_tokens: settings.maxOutputTokens || 512,
          }),
        }),
        timeout(120000),
      ]) as Response;

      if (!response.ok) {
        const errText = await response.text().catch(() => `HTTP ${response.status}`);
        onError(`${PROVIDER_PRESETS[settings.provider].label} error (${response.status}): ${errText.slice(0, 300)}`);
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        const json = await response.json().catch(() => null);
        const text = json?.choices?.[0]?.message?.content || '';
        if (text) {
          onChunk(text);
          onDone(text, undefined, true, undefined, rag.citations);
          return;
        }
        onError('Empty response from provider.');
        return;
      }

      const decoder = new TextDecoder();
      let sseBuffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split('\n');
        sseBuffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') {
            onDone(fullContent, undefined, true, undefined, rag.citations);
            return;
          }
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed.choices?.[0]?.delta?.content || parsed.choices?.[0]?.message?.content || '';
            if (delta) {
              fullContent += delta;
              onChunk(delta);
            }
          } catch { /* skip partial SSE json */ }
        }
      }

      if (fullContent) {
        onDone(fullContent, undefined, true, undefined, rag.citations);
        return;
      }
      onError('Empty response from provider.');
      return;
    } catch (err) {
      onError(`${PROVIDER_PRESETS[settings.provider].label} request failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }

  if (settings.provider === 'gemini') {
    const apiKey = (settings.apiKey || '').trim();
    if (!apiKey) {
      onError('API key is required for Google Gemini.');
      return;
    }
    const model = settings.model.trim();
    if (!model) {
      onError('Please select a Gemini model.');
      return;
    }

    try {
      const systemContent = `${settings.systemPrompt}\n\n${rag.contextText}`;
      const contents = [
        ...chatHistory.filter(h => h.content.trim()).slice(-8).map(h => ({
          role: h.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: h.content }],
        })),
        { role: 'user', parts: [{ text: userQuery }] },
      ];

      const response = await Promise.race([
        fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemContent }] },
            contents,
            generationConfig: {
              temperature: settings.temperature,
              maxOutputTokens: settings.maxOutputTokens || 512,
            },
          }),
        }),
        timeout(120000),
      ]) as Response;

      if (!response.ok) {
        const errText = await response.text().catch(() => `HTTP ${response.status}`);
        onError(`Gemini API error (${response.status}): ${errText.slice(0, 300)}`);
        return;
      }

      const data = await response.json();
      const parts = (data.candidates?.[0]?.content?.parts || []) as Array<{ text?: string }>;
      const text = parts.map(p => p.text || '').join('\n').trim();
      if (!text) {
        onError('Gemini API returned an empty response.');
        return;
      }
      onChunk(text);
      onDone(text, undefined, true, undefined, rag.citations);
      return;
    } catch (err) {
      onError(`Gemini request failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }

  onError(`Provider "${settings.provider}" is not configured or supported in browser mode yet.`);
}
