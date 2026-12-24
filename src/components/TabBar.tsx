import { useStore } from '../store';
import { X, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function TabBar() {
  const { t } = useTranslation();
  const { state, dispatch, createNote } = useStore();

  if (state.openTabs.length === 0) return null;

  return (
    <div
      className="flex items-end shrink-0"
      style={{
        height: 36,
        padding: '4px 8px 0',
        gap: 2,
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-surface)',
        overflowX: 'auto',
        overflowY: 'hidden',
      }}
    >
      {state.openTabs.map(tabId => {
        const note = state.notes.find(n => n.id === tabId);
        if (!note) return null;
        const active = tabId === state.activeNoteId;
        return (
          <div
            key={tabId}
            className="flex items-center gap-1.5 cursor-pointer"
            style={{
              height: 31,
              padding: '0 10px',
              borderTopLeftRadius: 6,
              borderTopRightRadius: 6,
              border: active ? '1px solid var(--border)' : '1px solid transparent',
              borderBottom: active ? '1px solid var(--bg-base)' : '1px solid transparent',
              marginBottom: active ? -1 : 0,
              background: active ? 'var(--bg-base)' : 'transparent',
              maxWidth: 190,
              minWidth: 100,
              transition: 'background 0.1s ease',
            }}
            onClick={() => dispatch({ type: 'SET_ACTIVE_TAB', payload: tabId })}
            onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'var(--bg-hover)'; }}
            onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}
          >
            <span
              style={{
                flex: 1,
                fontSize: 12,
                fontWeight: active ? 500 : 400,
                color: active ? 'var(--text)' : 'var(--text-muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {note.title}
            </span>
            <button
              aria-label={t('tabBar.closeTab', { title: note.title })}
              onClick={e => { e.stopPropagation(); dispatch({ type: 'CLOSE_TAB', payload: tabId }); }}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-dim)',
                cursor: 'pointer',
                padding: 2,
                display: 'flex',
                borderRadius: 4,
              }}
              onMouseEnter={e => { e.currentTarget.style.color = 'var(--text)'; e.currentTarget.style.background = 'var(--bg-elevated)'; }}
              onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-dim)'; e.currentTarget.style.background = 'none'; }}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        );
      })}

      <button
        onClick={() => createNote()}
        title={t('app.toolbar.newNote')}
        style={{
          width: 26,
          height: 26,
          marginBottom: 3,
          marginLeft: 2,
          borderRadius: 5,
          border: 'none',
          background: 'transparent',
          color: 'var(--text-muted)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
        onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text)'; }}
        onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-muted)'; }}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}
