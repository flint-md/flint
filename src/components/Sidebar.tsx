import { useState, useRef, useEffect } from 'react';
import { useStore } from '../store';
import { FileText, Folder, FolderOpen, ChevronRight, ChevronDown, Plus, FolderPlus, Search, Pin, Trash2, CalendarDays, Pencil, ChevronsUpDown, Waypoints, ArrowLeft, ArrowRight, ArrowLeftRight } from 'lucide-react';
import { getHandle, writeMarkdownFile } from '../services/filesystem';
import { useTranslation } from 'react-i18next';

export function Sidebar() {
  const { t } = useTranslation();
  const { state, dispatch, createNote, createFolder, openDailyNote, getBacklinks, getOutgoingLinks } = useStore();
  const [search, setSearch] = useState('');
  const [ctx, setCtx] = useState<{ type: 'note' | 'folder'; id: string; x: number; y: number } | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [renamingNoteId, setRenamingNoteId] = useState<string | null>(null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [nodesOpen, setNodesOpen] = useState(false);
  const [dragOverNodes, setDragOverNodes] = useState(false);

  const filtered = search.trim()
    ? state.notes.filter(n => n.title.toLowerCase().includes(search.toLowerCase()))
    : state.notes;

  const pinnedNotes = filtered.filter(n => n.pinned);
  const rootNotes = filtered.filter(n => !n.folderId && !n.pinned);
  const folders = state.folders;

  const activeVault = state.vaults.find(v => v.id === state.activeVaultId);
  const activeNote = state.notes.find(n => n.id === state.activeNoteId) || null;

  const outgoingNotes = activeNote ? getOutgoingLinks(activeNote.id) : [];
  const backlinkNotes = activeNote ? getBacklinks(activeNote.id) : [];
  const connectedMap = new Map<string, { id: string; title: string; dir: 'out' | 'in' | 'both' }>();
  for (const n of outgoingNotes) {
    connectedMap.set(n.id, { id: n.id, title: n.title, dir: 'out' });
  }
  for (const n of backlinkNotes) {
    const existing = connectedMap.get(n.id);
    if (existing) {
      existing.dir = 'both';
    } else {
      connectedMap.set(n.id, { id: n.id, title: n.title, dir: 'in' });
    }
  }
  const connectedNotes = Array.from(connectedMap.values());

  const handleNodesDragOver = (e: React.DragEvent) => {
    if (!activeNote) return;
    if (e.dataTransfer.types.includes('text/flint-note-title') || e.dataTransfer.types.includes('text/plain')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!dragOverNodes) setDragOverNodes(true);
    }
  };

  const handleNodesDragLeave = () => {
    setDragOverNodes(false);
  };

  const handleNodesDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverNodes(false);
    if (!activeNote) return;

    let droppedTitle = e.dataTransfer.getData('text/flint-note-title').trim();
    if (!droppedTitle) {
      const plain = e.dataTransfer.getData('text/plain').trim();
      const match = plain.match(/^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/);
      if (match) droppedTitle = match[1].trim();
    }
    if (!droppedTitle || droppedTitle.toLowerCase() === activeNote.title.toLowerCase()) return;

    const escaped = droppedTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const alreadyLinked = new RegExp(`\\[\\[${escaped}(?:\\|[^\\]]+)?\\]\\]`, 'i').test(activeNote.content);
    if (!alreadyLinked) {
      const separator = activeNote.content.length === 0 || activeNote.content.endsWith('\n') ? '' : '\n';
      const nextContent = `${activeNote.content}${separator}[[${droppedTitle}]]`;
      dispatch({ type: 'UPDATE_NOTE', payload: { id: activeNote.id, content: nextContent } });
      if (state.activeVaultId && state.hasFolderHandle) {
        try {
          const handle = await getHandle(state.activeVaultId);
          if (handle) await writeMarkdownFile(handle, activeNote.title, nextContent);
        } catch {
          // ignore fs sync error
        }
      }
    }
    setNodesOpen(true);
  };

  return (
    <div className="animate-slide-right flex flex-col shrink-0"
      style={{ width: 256, background: 'var(--bg-surface)', borderRight: '1px solid var(--border)' }}>

      {/* Search */}
      <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
        <label htmlFor="sidebar-search" className="sr-only">{t('sidebar.searchNotesLabel')}</label>
        <div className="flex items-center gap-2" style={{ padding: '6px 8px', background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 7, boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.02)' }}>
          <Search size={12} style={{ color: 'var(--text-dim)', flexShrink: 0 }} aria-hidden="true" />
          <input 
            id="sidebar-search"
            type="text" 
            placeholder={t('sidebar.searchPlaceholder')}
            value={search}
            onChange={e => setSearch(e.target.value)}
            aria-label={t('sidebar.filterAriaLabel')}
            style={{ flex: 1, background: 'none', border: 'none', color: 'var(--text)', fontSize: 12, outline: 'none' }} />
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-1" style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg-surface)' }}>
        <button 
          onClick={() => createNote()}
          title={t('sidebar.newNote')}
          aria-label={t('sidebar.newNoteAria')}
          style={{ padding: '4px 9px', background: 'var(--bg-elevated)', border: '1px solid var(--border-light)', color: 'var(--text-secondary)', fontSize: 11, borderRadius: 6, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}
          onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--border-focus)'; e.currentTarget.style.color = 'var(--text)'; }}
          onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-light)'; e.currentTarget.style.color = 'var(--text-secondary)'; }}>
          <Plus size={11} /> {t('sidebar.noteBtn')}
        </button>
        <button 
          onClick={() => setShowNewFolder(true)}
          title={t('sidebar.newFolder')}
          aria-label={t('sidebar.newFolderAria')}
          style={{ padding: '4px 9px', background: 'var(--bg-elevated)', border: '1px solid var(--border-light)', color: 'var(--text-secondary)', fontSize: 11, borderRadius: 6, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}
          onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--border-focus)'; e.currentTarget.style.color = 'var(--text)'; }}
          onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-light)'; e.currentTarget.style.color = 'var(--text-secondary)'; }}>
          <FolderPlus size={11} /> {t('sidebar.folderBtn')}
        </button>
        <button 
          onClick={() => openDailyNote()}
          title={t('sidebar.dailyNote')}
          aria-label={t('sidebar.dailyNoteAria')}
          style={{ padding: '4px 9px', background: 'var(--bg-elevated)', border: '1px solid var(--border-light)', color: 'var(--text-secondary)', fontSize: 11, borderRadius: 6, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}
          onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--border-focus)'; e.currentTarget.style.color = 'var(--text)'; }}
          onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-light)'; e.currentTarget.style.color = 'var(--text-secondary)'; }}>
          <CalendarDays size={11} /> {t('sidebar.dailyBtn')}
        </button>
      </div>

      {/* New folder input */}
      {showNewFolder && (
        <div style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)' }}>
          <input type="text" placeholder={t('sidebar.folderNamePlaceholder')} value={newFolderName}
            onChange={e => setNewFolderName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && newFolderName.trim()) { createFolder(newFolderName.trim()); setNewFolderName(''); setShowNewFolder(false); } if (e.key === 'Escape') setShowNewFolder(false); }}
            autoFocus
            style={{ width: '100%', padding: '4px 8px', background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', fontSize: 12, outline: 'none' }} />
        </div>
      )}

      {/* File tree */}
      <div className="flex-1 overflow-y-auto" style={{ padding: '6px 0' }} onClick={() => setCtx(null)}>
        {/* Pinned */}
        {pinnedNotes.length > 0 && (
          <>
            <div style={{ padding: '4px 12px', fontSize: 10, fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              {t('sidebar.pinned')}
            </div>
            {pinnedNotes.map(note => (
              <NoteItem key={note.id} note={note} active={note.id === state.activeNoteId}
                renaming={renamingNoteId === note.id}
                onRename={(newTitle) => { dispatch({ type: 'RENAME_NOTE', payload: { id: note.id, title: newTitle } }); setRenamingNoteId(null); }}
                onCancelRename={() => setRenamingNoteId(null)}
                onClick={() => dispatch({ type: 'OPEN_TAB', payload: note.id })}
                onContext={(e) => { e.preventDefault(); setCtx({ type: 'note', id: note.id, x: e.clientX, y: e.clientY }); }} />
            ))}
          </>
        )}

        {/* Folders */}
        {folders.map(folder => {
          const notes = filtered.filter(n => n.folderId === folder.id);
          const isRenaming = renamingFolderId === folder.id;
          return (
            <div key={folder.id}>
              <div 
                className="flex items-center gap-1 cursor-pointer"
                aria-label={folder.name}
                style={{ padding: '4px 12px', color: 'var(--text-muted)', fontSize: 12 }}
                onClick={() => !isRenaming && dispatch({ type: 'TOGGLE_FOLDER', payload: folder.id })}
                onContextMenu={e => { e.preventDefault(); setCtx({ type: 'folder', id: folder.id, x: e.clientX, y: e.clientY }); }}>
                {folder.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                {folder.collapsed ? <Folder size={13} /> : <FolderOpen size={13} />}
                
                {isRenaming ? (
                  <RenameInput 
                    initialValue={folder.name}
                    onSave={(newName) => { dispatch({ type: 'SET_STATE', payload: { ...state, folders: state.folders.map(f => f.id === folder.id ? { ...f, name: newName } : f) } }); setRenamingFolderId(null); }}
                    onCancel={() => setRenamingFolderId(null)}
                  />
                ) : (
                  <>
                    <span style={{ marginLeft: 4 }}>{folder.name}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-dim)' }}>{notes.length}</span>
                  </>
                )}
              </div>
              {!folder.collapsed && notes.map(note => (
                <NoteItem key={note.id} note={note} active={note.id === state.activeNoteId} indented
                  renaming={renamingNoteId === note.id}
                  onRename={(newTitle) => { dispatch({ type: 'RENAME_NOTE', payload: { id: note.id, title: newTitle } }); setRenamingNoteId(null); }}
                  onCancelRename={() => setRenamingNoteId(null)}
                  onClick={() => dispatch({ type: 'OPEN_TAB', payload: note.id })}
                  onContext={(e) => { e.preventDefault(); setCtx({ type: 'note', id: note.id, x: e.clientX, y: e.clientY }); }} />
              ))}
            </div>
          );
        })}

        {/* Root notes */}
        {rootNotes.map(note => (
          <NoteItem key={note.id} note={note} active={note.id === state.activeNoteId}
            renaming={renamingNoteId === note.id}
            onRename={(newTitle) => { dispatch({ type: 'RENAME_NOTE', payload: { id: note.id, title: newTitle } }); setRenamingNoteId(null); }}
            onCancelRename={() => setRenamingNoteId(null)}
            onClick={() => dispatch({ type: 'OPEN_TAB', payload: note.id })}
            onContext={(e) => { e.preventDefault(); setCtx({ type: 'note', id: note.id, x: e.clientX, y: e.clientY }); }} />
        ))}
      </div>

      {/* Connected nodes list above bottom bar */}
      {nodesOpen && (
        <div
          onDragOver={handleNodesDragOver}
          onDragLeave={handleNodesDragLeave}
          onDrop={handleNodesDrop}
          style={{
            borderTop: '1px solid var(--border)',
            background: dragOverNodes ? 'var(--bg-elevated)' : 'var(--bg-base)',
            maxHeight: 170,
            overflowY: 'auto',
            padding: '6px 8px',
          }}
        >
          <div className="flex items-center justify-between" style={{ padding: '2px 4px 6px', fontSize: 10, fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            <span>Nodes</span>
            <span>{activeNote ? connectedNotes.length : 0}</span>
          </div>
          {!activeNote ? (
            <div style={{ padding: '4px', fontSize: 11, color: 'var(--text-dim)' }}>
              Open a note to view nodes
            </div>
          ) : connectedNotes.length === 0 ? (
            <div style={{ padding: '4px', fontSize: 11, color: 'var(--text-dim)' }}>
              Drag a note here to link [[name]]
            </div>
          ) : (
            connectedNotes.map(item => (
              <button
                key={item.id}
                onClick={() => dispatch({ type: 'OPEN_TAB', payload: item.id })}
                className="flex items-center gap-2 w-full cursor-pointer"
                style={{
                  padding: '4px 6px',
                  borderRadius: 5,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--text-secondary)',
                  fontSize: 12,
                  textAlign: 'left',
                }}
                onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text)'; }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-secondary)'; }}
              >
                {item.dir === 'both' ? (
                  <ArrowLeftRight size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                ) : item.dir === 'out' ? (
                  <ArrowRight size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                ) : (
                  <ArrowLeft size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                )}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
              </button>
            ))
          )}
        </div>
      )}

      {/* Bottom vault switcher and nodes bar */}
      {activeVault && (
        <div
          className="flex items-center w-full shrink-0"
          style={{
            background: 'var(--bg-surface)',
            borderTop: '1px solid var(--border)',
          }}
        >
          <button
            onClick={() => dispatch({ type: 'TOGGLE_VAULT_MODAL', payload: true })}
            title={activeVault.name}
            className="flex items-center justify-between cursor-pointer"
            style={{
              flex: 1,
              minWidth: 0,
              padding: '7px 10px',
              background: 'var(--bg-surface)',
              border: 'none',
              color: 'var(--text-secondary)',
              fontSize: 12,
              textAlign: 'left',
            }}
            onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text)'; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'var(--bg-surface)'; e.currentTarget.style.color = 'var(--text-secondary)'; }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
              {activeVault.name}
            </span>
            <ChevronsUpDown size={13} style={{ color: 'var(--text-muted)', flexShrink: 0, marginLeft: 4 }} />
          </button>

          <button
            onClick={() => setNodesOpen(v => !v)}
            onDragOver={handleNodesDragOver}
            onDragLeave={handleNodesDragLeave}
            onDrop={handleNodesDrop}
            title="Drag notes here to connect [[name]] or click to view"
            className="flex items-center justify-between cursor-pointer"
            style={{
              flex: 1,
              minWidth: 0,
              padding: '7px 10px',
              background: dragOverNodes ? 'var(--bg-elevated)' : nodesOpen ? 'var(--bg-elevated)' : 'var(--bg-surface)',
              border: 'none',
              borderLeft: '1px solid var(--border)',
              outline: dragOverNodes ? '1px solid var(--accent)' : 'none',
              color: dragOverNodes || nodesOpen ? 'var(--text)' : 'var(--text-secondary)',
              fontSize: 12,
              textAlign: 'left',
            }}
            onMouseEnter={e => { if (!dragOverNodes) { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text)'; } }}
            onMouseLeave={e => { if (!dragOverNodes) { e.currentTarget.style.background = nodesOpen ? 'var(--bg-elevated)' : 'var(--bg-surface)'; e.currentTarget.style.color = nodesOpen ? 'var(--text)' : 'var(--text-secondary)'; } }}
          >
            <span className="flex items-center gap-1.5" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
              <Waypoints size={12} style={{ color: dragOverNodes ? 'var(--accent)' : 'var(--text-muted)', flexShrink: 0 }} />
              Nodes
            </span>
            <span style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 4, flexShrink: 0 }}>
              {activeNote ? connectedNotes.length : 0}
            </span>
          </button>
        </div>
      )}

      {/* Context menu */}
      {ctx && (
        <div 
          aria-label={ctx.type === 'note' ? t('sidebar.noteOptions') : t('sidebar.folderOptions')}
          style={{ position: 'fixed', left: ctx.x, top: ctx.y, zIndex: 300, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 0', minWidth: 140, boxShadow: '0 4px 16px rgba(0,0,0,0.45)' }}
          className="animate-scale-in">
          {ctx.type === 'note' && (
            <>
              <CtxItem icon={<Pencil size={12} />} label={t('sidebar.renameNote')} onClick={() => { setRenamingNoteId(ctx.id); setCtx(null); }} />
              <CtxItem icon={<Pin size={12} />} label={t('sidebar.togglePin')} onClick={() => { dispatch({ type: 'PIN_NOTE', payload: ctx.id }); setCtx(null); }} />
              <CtxItem icon={<Trash2 size={12} />} label={t('sidebar.deleteNote')} onClick={() => { dispatch({ type: 'DELETE_NOTE', payload: ctx.id }); setCtx(null); }} />
            </>
          )}
          {ctx.type === 'folder' && (
            <>
              <CtxItem icon={<Pencil size={12} />} label={t('sidebar.renameFolder')} onClick={() => { setRenamingFolderId(ctx.id); setCtx(null); }} />
              <CtxItem icon={<Plus size={12} />} label={t('sidebar.newNoteHere')} onClick={() => { createNote(ctx.id); setCtx(null); }} />
              <CtxItem icon={<Trash2 size={12} />} label={t('sidebar.deleteFolder')} onClick={() => { dispatch({ type: 'DELETE_FOLDER', payload: ctx.id }); setCtx(null); }} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function NoteItem({ note, active, indented, renaming, onClick, onContext, onRename, onCancelRename }: { note: { id: string; title: string }; active: boolean; indented?: boolean; renaming?: boolean; onClick: () => void; onContext: (e: React.MouseEvent) => void; onRename?: (title: string) => void; onCancelRename?: () => void; }) {
  const handleDragStart = (e: React.DragEvent<HTMLDivElement>) => {
    e.dataTransfer.setData('text/flint-note-id', note.id);
    e.dataTransfer.setData('text/flint-note-title', note.title);
    e.dataTransfer.setData('text/plain', `[[${note.title}]]`);
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <div className="flex items-center gap-2 cursor-pointer"
      role="treeitem"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      draggable={!renaming}
      style={{ padding: '4px 12px', paddingLeft: indented ? 28 : 12, margin: '1px 6px', borderRadius: 5, background: active ? 'var(--bg-elevated)' : 'transparent', transition: 'background 0.08s' }}
      onClick={() => !renaming && onClick()}
      onDragStart={handleDragStart}
      onContextMenu={onContext}
      onMouseEnter={e => { if (!active && !renaming) e.currentTarget.style.background = 'var(--bg-hover)'; }}
      onMouseLeave={e => { if (!active && !renaming) e.currentTarget.style.background = 'transparent'; }}>
      <FileText size={13} style={{ color: active ? 'var(--accent-hover)' : 'var(--text-muted)', flexShrink: 0 }} aria-hidden="true" />
      {renaming ? (
        <RenameInput initialValue={note.title} onSave={onRename!} onCancel={onCancelRename!} />
      ) : (
        <span style={{ fontSize: 12, color: active ? 'var(--text)' : 'var(--text-secondary)', fontWeight: active ? 500 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{note.title}</span>
      )}
    </div>
  );
}

function RenameInput({ initialValue, onSave, onCancel }: { initialValue: string; onSave: (val: string) => void; onCancel: () => void; }) {
  const [val, setVal] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <input 
      ref={inputRef}
      value={val}
      onChange={e => setVal(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onSave(val.trim() || initialValue);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
      onBlur={() => onSave(val.trim() || initialValue)}
      onClick={e => e.stopPropagation()}
      style={{
        flex: 1, padding: '2px 4px', background: 'var(--bg-deep)', border: '1px solid var(--border-focus)', 
        borderRadius: 4, color: 'var(--text)', fontSize: 12, outline: 'none', marginLeft: 2
      }}
    />
  );
}

function CtxItem({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void; }) {
  return (
    <button 
      className="flex items-center gap-2 cursor-pointer"
      style={{ padding: '5px 12px', fontSize: 12, color: 'var(--text-secondary)', transition: 'background 0.08s', background: 'transparent', border: 'none', width: '100%', textAlign: 'left' }}
      onClick={onClick}
      onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text)'; }}
      onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-secondary)'; }}>
      {icon} {label}
    </button>
  );
}
