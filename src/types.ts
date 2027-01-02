export interface Note {
  id: string;
  title: string;
  content: string;
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  filePath?: string; // for folder-based vaults
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  collapsed: boolean;
}

export interface Vault {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  lastOpened: number;
  isFolderVault?: boolean;
  folderPath?: string;
}

// JSON Canvas 1.0 Specification Types
export type CanvasNodeType = 'text' | 'file' | 'link' | 'group' | 'note';
export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasEnd = 'none' | 'arrow';

export interface CanvasCard {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  type: CanvasNodeType;
  noteId?: string;
  content?: string;
  file?: string;
  url?: string;
  label?: string;
  color?: string; // JSON Canvas 1-6 preset or hex
  background?: string;
}

export interface CanvasConnection {
  id: string;
  fromCard: string;
  toCard: string;
  fromSide: CanvasSide;
  toSide: CanvasSide;
  fromEnd?: CanvasEnd;
  toEnd?: CanvasEnd;
  color?: string;
  label?: string;
}

export interface JSONCanvasNode {
  id: string;
  type: 'text' | 'file' | 'link' | 'group';
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
  background?: string;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat';
}

export interface JSONCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd?: CanvasEnd;
  color?: string;
  label?: string;
}

export interface JSONCanvasData {
  nodes: JSONCanvasNode[];
  edges: JSONCanvasEdge[];
}

export interface VaultWorkspace {
  notes: Note[];
  folders: Folder[];
  openTabs: string[];
  activeNoteId: string | null;
  hasFolderHandle: boolean;
  canvasCards?: CanvasCard[];
  canvasConnections?: CanvasConnection[];
}

export type ViewMode = 'edit' | 'split' | 'preview';

export interface FlintSettings {
  fontSize: number;
  spellCheck: boolean;
  autoSave: boolean;
  showLineNumbers: boolean;
  tabSize: number;
  wordWrap: boolean;
  theme: 'dark' | 'light' | 'rose' | 'ocean' | 'forest' | 'amber';
  editorStyle: 'split' | 'tiptap';
  language: 'en' | 'de' | 'fr' | 'ru';
}

export type ContextScope = 'all' | 'active' | 'open' | 'selected';

export interface ChatCitation {
  noteId: string;
  title: string;
  snippet: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  isError?: boolean;
  timestamp: number;
  noteContext?: string[];
  webResults?: string;
  citations?: ChatCitation[];
}

export interface AIAction {
  type: 'update_note' | 'rename_note' | 'create_note' | 'delete_note';
  target?: 'active' | 'id' | 'title';
  noteId?: string;
  matchTitle?: string;
  title?: string;
  content?: string;
}

export type AIProvider = 'ollama' | 'openrouter' | 'nvidia-nim' | 'openai' | 'gemini' | 'openai-compatible';

export interface AISettings {
  provider: AIProvider;
  ollamaUrl: string;
  apiKey: string;
  apiBaseUrl: string;
  maxOutputTokens?: number;
  model: string;
  maxContextNotes: number;
  temperature: number;
  systemPrompt: string;
  internetAccess: boolean;
  contextScope?: ContextScope;
  selectedContextNoteIds?: string[];
}

export interface AppState {
  vaults: Vault[];
  vaultData: Record<string, VaultWorkspace>;
  activeVaultId: string | null;
  notes: Note[];
  folders: Folder[];
  openTabs: string[];
  activeNoteId: string | null;
  viewMode: ViewMode;
  sidebarOpen: boolean;
  rightPanelOpen: boolean;
  showGraphView: boolean;
  showCanvasView: boolean;
  showSearch: boolean;
  showCommandPalette: boolean;
  settingsOpen: boolean;
  vaultModalOpen: boolean;
  showAIChat: boolean;
  aiMessages: ChatMessage[];
  aiSettings: AISettings;
  hasFolderHandle: boolean; // whether current vault has a live folder handle
  appSettings: FlintSettings;
}
