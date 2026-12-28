import type { Note, ContextScope } from '../types';

export interface RagChunk {
  noteId: string;
  noteTitle: string;
  heading: string;
  text: string;
  tokens: string[];
}

export interface RagCitation {
  noteId: string;
  title: string;
  snippet: string;
}

const STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'and', 'a', 'an', 'in', 'to', 'of', 'for',
  'it', 'that', 'this', 'with', 'as', 'by', 'from', 'or', 'be', 'are', 'was',
  'were', 'been', 'have', 'has', 'had', 'do', 'does', 'did', 'but', 'not',
  'you', 'your', 'me', 'my', 'we', 'our', 'they', 'their', 'what', 'how', 'why',
]);

export function tokenize(text: string): string[] {
  const raw = text.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) || [];
  return raw.filter(t => t.length > 1 && !STOP_WORDS.has(t));
}

export function filterNotesByScope(
  notes: Note[],
  scope: ContextScope = 'all',
  activeNoteId: string | null,
  openNoteIds: string[],
  selectedNoteIds: string[] = [],
): Note[] {
  if (scope === 'active') {
    return activeNoteId ? notes.filter(n => n.id === activeNoteId) : [];
  }
  if (scope === 'open') {
    const openSet = new Set(openNoteIds);
    return notes.filter(n => openSet.has(n.id));
  }
  if (scope === 'selected') {
    const selSet = new Set(selectedNoteIds);
    return notes.filter(n => selSet.has(n.id));
  }
  return notes;
}

export function chunkNote(note: Note): RagChunk[] {
  const lines = note.content.split('\n');
  const chunks: RagChunk[] = [];
  let currentHeading = note.title;
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (!text) return;
    // Split large sections into ~550-char slices
    if (text.length <= 600) {
      chunks.push({
        noteId: note.id,
        noteTitle: note.title,
        heading: currentHeading,
        text,
        tokens: tokenize(`${note.title} ${currentHeading} ${text}`),
      });
    } else {
      const paragraphs = text.split(/\n{2,}/);
      let slice = '';
      for (const p of paragraphs) {
        if (slice && slice.length + p.length > 550) {
          chunks.push({
            noteId: note.id,
            noteTitle: note.title,
            heading: currentHeading,
            text: slice.trim(),
            tokens: tokenize(`${note.title} ${currentHeading} ${slice}`),
          });
          slice = p;
        } else {
          slice = slice ? `${slice}\n\n${p}` : p;
        }
      }
      if (slice.trim()) {
        chunks.push({
          noteId: note.id,
          noteTitle: note.title,
          heading: currentHeading,
          text: slice.trim(),
          tokens: tokenize(`${note.title} ${currentHeading} ${slice}`),
        });
      }
    }
    buffer = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,4}\s+(.+)/);
    if (headingMatch) {
      flush();
      currentHeading = headingMatch[1].trim();
    } else {
      buffer.push(line);
    }
  }
  flush();

  if (chunks.length === 0) {
    chunks.push({
      noteId: note.id,
      noteTitle: note.title,
      heading: note.title,
      text: note.content.trim() || note.title,
      tokens: tokenize(note.title),
    });
  }
  return chunks;
}

export function retrieveRagContext(
  notes: Note[],
  query: string,
  activeNoteId: string | null,
  openNoteIds: string[],
  maxNotes: number,
): { contextText: string; citations: RagCitation[] } {
  if (!notes.length) {
    return { contextText: 'No notes in selected context scope.', citations: [] };
  }

  const allChunks = notes.flatMap(chunkNote);
  const queryTokens = tokenize(query);
  const numDocs = allChunks.length || 1;
  const avgDocLen =
    allChunks.reduce((sum, c) => sum + c.tokens.length, 0) / numDocs || 1;

  // Document frequency for BM25 IDF
  const df = new Map<string, number>();
  for (const chunk of allChunks) {
    const unique = new Set(chunk.tokens);
    for (const tok of unique) {
      df.set(tok, (df.get(tok) || 0) + 1);
    }
  }

  const k1 = 1.5;
  const b = 0.75;
  const openSet = new Set(openNoteIds);

  const scored = allChunks.map(chunk => {
    const tfMap = new Map<string, number>();
    for (const tok of chunk.tokens) {
      tfMap.set(tok, (tfMap.get(tok) || 0) + 1);
    }

    let bm25 = 0;
    const docLen = chunk.tokens.length || 1;
    for (const qTok of queryTokens) {
      const tf = tfMap.get(qTok) || 0;
      if (tf === 0) continue;
      const docFreq = df.get(qTok) || 0;
      const idf = Math.log(1 + (numDocs - docFreq + 0.5) / (docFreq + 0.5));
      const num = tf * (k1 + 1);
      const den = tf + k1 * (1 - b + (b * docLen) / avgDocLen);
      bm25 += idf * (num / den);
    }

    let boost = 0;
    if (chunk.noteId === activeNoteId) boost += 1.2;
    if (openSet.has(chunk.noteId)) boost += 0.5;
    const titleLower = chunk.noteTitle.toLowerCase();
    for (const qTok of queryTokens) {
      if (titleLower.includes(qTok)) boost += 1.5;
    }

    return { chunk, score: bm25 + boost };
  });

  // 1-hop wiki-link graph expansion from top matched notes
  const titleToId = new Map(notes.map(n => [n.title.toLowerCase(), n.id]));
  const topNoteIds = new Set(
    [...scored]
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(s => s.chunk.noteId),
  );
  const linkedNoteIds = new Set<string>();
  for (const n of notes) {
    if (!topNoteIds.has(n.id)) continue;
    for (const m of n.content.matchAll(/\[\[([^\]|]+?)(?:\|[^\]]+)?\]\]/g)) {
      const targetId = titleToId.get(m[1].trim().toLowerCase());
      if (targetId) linkedNoteIds.add(targetId);
    }
  }

  for (const item of scored) {
    if (linkedNoteIds.has(item.chunk.noteId)) {
      item.score += 0.8;
    }
  }

  const maxChunks = Math.max(4, maxNotes * 2);
  const topChunks = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxChunks);

  const citationMap = new Map<string, RagCitation>();
  const contextLines: string[] = [
    `Vault context (${notes.length} notes in scope, ${topChunks.length} retrieved passages):`,
    'Cite note titles in brackets like [Note Title] when referencing information from the notes.',
    '',
  ];

  for (const { chunk } of topChunks) {
    contextLines.push(`### [${chunk.noteTitle}] (${chunk.heading})`);
    contextLines.push(chunk.text);
    contextLines.push('');
    if (!citationMap.has(chunk.noteId)) {
      citationMap.set(chunk.noteId, {
        noteId: chunk.noteId,
        title: chunk.noteTitle,
        snippet: chunk.text.slice(0, 140),
      });
    }
  }

  return {
    contextText: contextLines.join('\n'),
    citations: Array.from(citationMap.values()),
  };
}
