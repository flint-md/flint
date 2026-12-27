import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useStore } from '../store';
import {
  StickyNote,
  FileText,
  Square,
  Link2,
  Upload,
  Download,
  RotateCcw,
  Maximize2,
  Trash2,
  Copy,
  Edit3,
  Eye,
  ExternalLink,
  X,
  Search,
  Plus,
  Minus,
  Settings,
  Undo2,
  Redo2,
  Palette,
  Grid,
  Magnet,
  Lock,
  Check,
  Scan,
  ImageDown
} from 'lucide-react';
import { downloadBlob } from '../utils/export';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  CanvasCard,
  CanvasConnection,
  CanvasSide,
  JSONCanvasData,
  JSONCanvasNode,
  JSONCanvasEdge
} from '../types';

// JSON CANVAS 1.0 SPECIFICATION PALETTE & CONSTANTS

export const CANVAS_COLORS: Record<string, { label: string; border: string; bg: string; text: string }> = {
  '1': { label: 'Red',    border: '#fb464c', bg: 'rgba(251, 70, 76, 0.07)',  text: '#fb464c' },
  '2': { label: 'Orange', border: '#e9973f', bg: 'rgba(233, 151, 63, 0.07)', text: '#e9973f' },
  '3': { label: 'Yellow', border: '#e0de71', bg: 'rgba(224, 222, 113, 0.07)', text: '#e0de71' },
  '4': { label: 'Green',  border: '#44cf6e', bg: 'rgba(68, 207, 110, 0.07)', text: '#44cf6e' },
  '5': { label: 'Cyan',   border: '#53dfdd', bg: 'rgba(83, 223, 221, 0.07)', text: '#53dfdd' },
  '6': { label: 'Purple', border: '#a882ff', bg: 'rgba(168, 130, 255, 0.07)', text: '#a882ff' },
};

const DEFAULT_BORDER = 'var(--border, #3c3c3c)';
const DEFAULT_EDGE_COLOR = 'var(--text-muted, #6b6b6b)';
const ACCENT_COLOR = '#3b82f6';
const GRID_SIZE = 20;

function resolveColor(key?: string, fallbackBorder = DEFAULT_BORDER) {
  if (!key) {
    return {
      label: 'Default',
      border: fallbackBorder,
      bg: 'rgba(255, 255, 255, 0.025)',
      text: '#999999',
      isThemed: false,
    };
  }
  if (CANVAS_COLORS[key]) {
    return { ...CANVAS_COLORS[key], isThemed: true };
  }
  if (key.startsWith('#')) {
    return {
      label: 'Custom',
      border: key,
      bg: `${key}12`,
      text: key,
      isThemed: true,
    };
  }
  return {
    label: 'Default',
    border: fallbackBorder,
    bg: 'rgba(255, 255, 255, 0.025)',
    text: '#999999',
    isThemed: false,
  };
}

// Storage key helper
function getCanvasStorageKey(vaultId: string | null) {
  return `flint-canvas-v2-${vaultId || 'default'}`;
}

interface CanvasSnapshot {
  cards: CanvasCard[];
  connections: CanvasConnection[];
}

function loadCanvasState(vaultId: string | null): CanvasSnapshot {
  try {
    const raw = localStorage.getItem(getCanvasStorageKey(vaultId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.cards)) {
        return {
          cards: parsed.cards,
          connections: Array.isArray(parsed.connections) ? parsed.connections : [],
        };
      }
    }
  } catch {
    // fallback
  }
  return { cards: [], connections: [] };
}

function saveCanvasState(vaultId: string | null, data: CanvasSnapshot) {
  try {
    localStorage.setItem(getCanvasStorageKey(vaultId), JSON.stringify(data));
  } catch {
    // ignore
  }
}

// GEOMETRY & SMART CURVES

function getSidePoint(card: CanvasCard, side: CanvasSide) {
  switch (side) {
    case 'top':    return { x: card.x + card.w / 2, y: card.y };
    case 'bottom': return { x: card.x + card.w / 2, y: card.y + card.h };
    case 'left':   return { x: card.x, y: card.y + card.h / 2 };
    case 'right':  return { x: card.x + card.w, y: card.y + card.h / 2 };
  }
}

function offsetFromSide(pt: { x: number; y: number }, side: CanvasSide, dist = 5) {
  switch (side) {
    case 'top':    return { x: pt.x, y: pt.y - dist };
    case 'bottom': return { x: pt.x, y: pt.y + dist };
    case 'left':   return { x: pt.x - dist, y: pt.y };
    case 'right':  return { x: pt.x + dist, y: pt.y };
  }
}

function getArrowRotation(side: CanvasSide): number {
  switch (side) {
    case 'top':    return 180;
    case 'bottom': return 0;
    case 'left':   return 90;
    case 'right':  return -90;
  }
}

function getClosestSide(card: CanvasCard, targetPt: { x: number; y: number }): CanvasSide {
  const sides: CanvasSide[] = ['top', 'right', 'bottom', 'left'];
  let bestDist = Infinity;
  let bestSide: CanvasSide = 'left';
  for (const s of sides) {
    const pt = getSidePoint(card, s);
    const d = Math.hypot(pt.x - targetPt.x, pt.y - targetPt.y);
    if (d < bestDist) {
      bestDist = d;
      bestSide = s;
    }
  }
  return bestSide;
}

function getControlPoint(pt: { x: number; y: number }, side: CanvasSide, offset: number) {
  switch (side) {
    case 'top':    return { x: pt.x, y: pt.y - offset };
    case 'bottom': return { x: pt.x, y: pt.y + offset };
    case 'left':   return { x: pt.x - offset, y: pt.y };
    case 'right':  return { x: pt.x + offset, y: pt.y };
  }
}

function createBezierCurve(
  p1: { x: number; y: number }, s1: CanvasSide,
  p2: { x: number; y: number }, s2: CanvasSide | null
) {
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);

  if (!s2) {
    const offset = Math.min(Math.max(dist / 2, 50), 110);
    const c1 = getControlPoint(p1, s1, offset);
    return `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${p2.x} ${p2.y}, ${p2.x} ${p2.y}`;
  }

  const offset = Math.min(Math.max(dist / 2, 70), 150);
  const c1 = getControlPoint(p1, s1, offset);
  const c2 = getControlPoint(p2, s2, offset);

  return `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`;
}

function getBezierMidpoint(
  p1: { x: number; y: number }, s1: CanvasSide,
  p2: { x: number; y: number }, s2: CanvasSide
) {
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const offset = Math.min(Math.max(dist / 2, 70), 150);
  const c1 = getControlPoint(p1, s1, offset);
  const c2 = getControlPoint(p2, s2, offset);

  const t = 0.5;
  const mt = 0.5;
  const x = mt*mt*mt * p1.x + 3*mt*mt*t * c1.x + 3*mt*t*t * c2.x + t*t*t * p2.x;
  const y = mt*mt*mt * p1.y + 3*mt*mt*t * c1.y + 3*mt*t*t * c2.y + t*t*t * p2.y;
  return { x, y };
}

// MAIN COMPONENT

export function CanvasView() {
  const { state, dispatch } = useStore();
  const notes = state.notes;

  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Canvas Core Data State
  const [cards, setCards] = useState<CanvasCard[]>([]);
  const [connections, setConnections] = useState<CanvasConnection[]>([]);
  const cardsRef = useRef<CanvasCard[]>(cards);
  cardsRef.current = cards;
  const connectionsRef = useRef<CanvasConnection[]>(connections);
  connectionsRef.current = connections;

  // Undo / Redo History
  const [history, setHistory] = useState<CanvasSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<CanvasSnapshot[]>([]);

  // Canvas Quick Settings
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [snapToObjects, setSnapToObjects] = useState(true);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);

  // Selection, Hover & Editing
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);

  // Modals & Search
  const [showNotePicker, setShowNotePicker] = useState(false);
  const [noteSearch, setNoteSearch] = useState('');
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [linkInput, setLinkInput] = useState('');

  // Right Click Context Menu
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; worldX: number; worldY: number } | null>(null);

  // Viewport Pan & Zoom
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const isPanningRef = useRef(false);
  const panStartRef = useRef({ mouseX: 0, mouseY: 0, initialPanX: 0, initialPanY: 0 });

  // Spacebar Hand Tool
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const spacePressedRef = useRef(false);

  // Dragging & Resizing Refs
  const isDraggingCardRef = useRef(false);
  const dragInfoRef = useRef<{
    cardId: string;
    startX: number;
    startY: number;
    cardsMap: Record<string, { x: number; y: number }>;
    beforeSnapshot: CanvasSnapshot;
  } | null>(null);

  const isResizingRef = useRef(false);
  const resizeInfoRef = useRef<{
    cardId: string;
    handle: string;
    startX: number;
    startY: number;
    initial: { x: number; y: number; w: number; h: number };
    beforeSnapshot: CanvasSnapshot;
  } | null>(null);

  // Connection Dragging
  const [activeConnection, setActiveConnection] = useState<{
    cardId: string;
    side: CanvasSide;
    currentPt: { x: number; y: number };
  } | null>(null);
  const [connectionSnapTargetId, setConnectionSnapTargetId] = useState<string | null>(null);

  // Save to persistence
  const persistCanvas = useCallback(
    (newCards: CanvasCard[], newConns: CanvasConnection[], pushHistoryFrom?: CanvasSnapshot) => {
      if (pushHistoryFrom) {
        setHistory((h) => [...h.slice(-39), pushHistoryFrom]);
        setRedoStack([]);
      }
      saveCanvasState(state.activeVaultId, { cards: newCards, connections: newConns });
      dispatch({ type: 'UPDATE_CANVAS_DATA', payload: { cards: newCards, connections: newConns } });
    },
    [state.activeVaultId, dispatch]
  );

  const currentSnapshot = useCallback(
    (): CanvasSnapshot => ({
      cards: cardsRef.current.map((c) => ({ ...c })),
      connections: connectionsRef.current.map((c) => ({ ...c })),
    }),
    []
  );

  const handleUndo = useCallback(() => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    const curr = currentSnapshot();
    setHistory((h) => h.slice(0, -1));
    setRedoStack((r) => [...r, curr]);
    setCards(prev.cards);
    setConnections(prev.connections);
    persistCanvas(prev.cards, prev.connections);
  }, [history, currentSnapshot, persistCanvas]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    const curr = currentSnapshot();
    setRedoStack((r) => r.slice(0, -1));
    setHistory((h) => [...h, curr]);
    setCards(next.cards);
    setConnections(next.connections);
    persistCanvas(next.cards, next.connections);
  }, [redoStack, currentSnapshot, persistCanvas]);

  // Load Canvas state on mount or vault switch (empty by default)
  useEffect(() => {
    const saved = loadCanvasState(state.activeVaultId);
    setCards(saved.cards);
    setConnections(saved.connections);
  }, [state.activeVaultId]);

  // Convert Screen Coordinates to Canvas World Coordinates
  const clientToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan, zoom]
  );

  // Zoom Controls
  const zoomIn = () => setZoom((z) => Math.min(Number((z * 1.2).toFixed(2)), 3));
  const zoomOut = () => setZoom((z) => Math.max(Number((z / 1.2).toFixed(2)), 0.15));
  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const zoomToRect = (x: number, y: number, w: number, h: number, maxScale = 1.2) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const padding = 100;
    const cw = w + padding * 2;
    const ch = h + padding * 2;
    const scale = Math.min(rect.width / cw, rect.height / ch, maxScale);
    const midX = x + w / 2;
    const midY = y + h / 2;
    setZoom(Number(scale.toFixed(2)));
    setPan({
      x: Math.round(rect.width / 2 - midX * scale),
      y: Math.round(rect.height / 2 - midY * scale),
    });
  };

  const fitToContent = () => {
    if (cards.length === 0) {
      resetView();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    cards.forEach((c) => {
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x + c.w);
      maxY = Math.max(maxY, c.y + c.h);
    });
    zoomToRect(minX, minY, maxX - minX, maxY - minY, 1.2);
  };

  // Snap helper
  const snapCoord = useCallback(
    (val: number) => (snapToGrid ? Math.round(val / GRID_SIZE) * GRID_SIZE : Math.round(val)),
    [snapToGrid]
  );

  // Wheel Pan & Zoom
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextZoom = Math.min(Math.max(Number((zoom * zoomFactor).toFixed(3)), 0.15), 3);

      const worldX = (mouseX - pan.x) / zoom;
      const worldY = (mouseY - pan.y) / zoom;

      setZoom(nextZoom);
      setPan({
        x: mouseX - worldX * nextZoom,
        y: mouseY - worldY * nextZoom,
      });
    } else {
      setPan((p) => ({
        x: p.x - e.deltaX,
        y: p.y - e.deltaY,
      }));
    }
  };

  // Background Mouse Down (Pan)
  const handleContainerMouseDown = (e: React.MouseEvent) => {
    if (contextMenu) setContextMenu(null);
    if (showSettingsMenu) setShowSettingsMenu(false);
    if (showColorPicker) setShowColorPicker(false);

    const target = e.target as HTMLElement;
    const isInsideNode = target.closest('[data-canvas-node]');
    const isInteractive = target.closest('button, input, textarea, a, [data-interactive]');

    if (e.button === 1 || spacePressedRef.current || (!isInsideNode && !isInteractive && e.button === 0)) {
      setSelectedCardId(null);
      setSelectedEdgeId(null);
      setEditingCardId(null);

      isPanningRef.current = true;
      panStartRef.current = {
        mouseX: e.clientX,
        mouseY: e.clientY,
        initialPanX: pan.x,
        initialPanY: pan.y,
      };
    }
  };

  // Double Click on Empty Canvas -> Create New Text Card at Cursor
  const handleContainerDoubleClick = (e: React.MouseEvent) => {
    if (isReadOnly) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-canvas-node]') || target.closest('button, input, textarea, a, [data-interactive]')) {
      return;
    }
    const pt = clientToWorld(e.clientX, e.clientY);
    const snapBefore = currentSnapshot();
    const newCard: CanvasCard = {
      id: `text-${Date.now()}`,
      type: 'text',
      x: snapCoord(pt.x - 140),
      y: snapCoord(pt.y - 80),
      w: 280,
      h: 160,
      content: '',
    };
    const nextCards = [...cardsRef.current, newCard];
    setCards(nextCards);
    setSelectedCardId(newCard.id);
    setEditingCardId(newCard.id);
    persistCanvas(nextCards, connectionsRef.current, snapBefore);
  };

  // Right Click Context Menu
  const handleContextMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-canvas-node]') || target.closest('button, input, textarea, a')) {
      return;
    }
    e.preventDefault();
    const pt = clientToWorld(e.clientX, e.clientY);
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      worldX: pt.x,
      worldY: pt.y,
    });
  };

  // Card Mouse Down (Start Dragging)
  const handleCardMouseDown = (e: React.MouseEvent, card: CanvasCard) => {
    if (spacePressedRef.current || e.button !== 0) return;

    const target = e.target as HTMLElement;
    if (
      ['BUTTON', 'INPUT', 'TEXTAREA', 'A'].includes(target.tagName) ||
      target.closest('[data-connection-port]') ||
      target.closest('[data-resize-handle]')
    ) {
      return;
    }

    e.stopPropagation();
    setSelectedCardId(card.id);
    setSelectedEdgeId(null);
    setShowColorPicker(false);

    if (isReadOnly) return;

    isDraggingCardRef.current = true;
    const initialMap: Record<string, { x: number; y: number }> = {};
    initialMap[card.id] = { x: card.x, y: card.y };

    if (card.type === 'group') {
      cardsRef.current.forEach((other) => {
        if (
          other.id !== card.id &&
          other.x >= card.x &&
          other.y >= card.y &&
          other.x + other.w <= card.x + card.w &&
          other.y + other.h <= card.y + card.h
        ) {
          initialMap[other.id] = { x: other.x, y: other.y };
        }
      });
    }

    dragInfoRef.current = {
      cardId: card.id,
      startX: e.clientX,
      startY: e.clientY,
      cardsMap: initialMap,
      beforeSnapshot: currentSnapshot(),
    };
  };

  // Resize Handle Mouse Down
  const handleResizeMouseDown = (e: React.MouseEvent, card: CanvasCard, handle: string) => {
    if (isReadOnly) return;
    e.stopPropagation();
    isResizingRef.current = true;
    resizeInfoRef.current = {
      cardId: card.id,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      initial: { x: card.x, y: card.y, w: card.w, h: card.h },
      beforeSnapshot: currentSnapshot(),
    };
  };

  // Connection Port Mouse Down
  const handlePortMouseDown = (e: React.MouseEvent, cardId: string, side: CanvasSide) => {
    if (isReadOnly) return;
    e.stopPropagation();
    const pt = clientToWorld(e.clientX, e.clientY);
    setActiveConnection({ cardId, side, currentPt: pt });
  };

  // Global Mouse Move & Mouse Up Listeners
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isPanningRef.current) {
        const dx = e.clientX - panStartRef.current.mouseX;
        const dy = e.clientY - panStartRef.current.mouseY;
        setPan({
          x: Math.round(panStartRef.current.initialPanX + dx),
          y: Math.round(panStartRef.current.initialPanY + dy),
        });
      }

      if (isDraggingCardRef.current && dragInfoRef.current) {
        const dx = (e.clientX - dragInfoRef.current.startX) / zoom;
        const dy = (e.clientY - dragInfoRef.current.startY) / zoom;
        const map = dragInfoRef.current.cardsMap;
        const primaryId = dragInfoRef.current.cardId;
        const primaryOrig = map[primaryId];

        let targetDx = dx;
        let targetDy = dy;

        if (primaryOrig) {
          let nx = primaryOrig.x + dx;
          let ny = primaryOrig.y + dy;

          // Snap to objects (edge/center alignment within 10px)
          if (snapToObjects) {
            const movingCard = cardsRef.current.find((c) => c.id === primaryId);
            if (movingCard) {
              for (const other of cardsRef.current) {
                if (map[other.id]) continue;
                if (Math.abs(nx - other.x) < 10) nx = other.x;
                else if (Math.abs(nx + movingCard.w - (other.x + other.w)) < 10) nx = other.x + other.w - movingCard.w;
                if (Math.abs(ny - other.y) < 10) ny = other.y;
                else if (Math.abs(ny + movingCard.h - (other.y + other.h)) < 10) ny = other.y + other.h - movingCard.h;
              }
            }
          }

          if (snapToGrid) {
            nx = Math.round(nx / GRID_SIZE) * GRID_SIZE;
            ny = Math.round(ny / GRID_SIZE) * GRID_SIZE;
          }

          targetDx = nx - primaryOrig.x;
          targetDy = ny - primaryOrig.y;
        }

        setCards((prev) =>
          prev.map((c) => {
            if (map[c.id]) {
              return {
                ...c,
                x: Math.round(map[c.id].x + targetDx),
                y: Math.round(map[c.id].y + targetDy),
              };
            }
            return c;
          })
        );
      }

      if (isResizingRef.current && resizeInfoRef.current) {
        const dx = (e.clientX - resizeInfoRef.current.startX) / zoom;
        const dy = (e.clientY - resizeInfoRef.current.startY) / zoom;
        const { handle, initial } = resizeInfoRef.current;
        const targetId = resizeInfoRef.current.cardId;

        setCards((prev) =>
          prev.map((c) => {
            if (c.id !== targetId) return c;
            let nx = initial.x;
            let ny = initial.y;
            let nw = initial.w;
            let nh = initial.h;

            if (handle.includes('e')) nw = Math.max(snapCoord(initial.w + dx), 100);
            if (handle.includes('s')) nh = Math.max(snapCoord(initial.h + dy), 44);
            if (handle.includes('w')) {
              const rawNx = snapCoord(initial.x + dx);
              const maxNx = initial.x + initial.w - 100;
              nx = Math.min(rawNx, maxNx);
              nw = initial.x + initial.w - nx;
            }
            if (handle.includes('n')) {
              const rawNy = snapCoord(initial.y + dy);
              const maxNy = initial.y + initial.h - 44;
              ny = Math.min(rawNy, maxNy);
              nh = initial.y + initial.h - ny;
            }

            return { ...c, x: Math.round(nx), y: Math.round(ny), w: Math.round(nw), h: Math.round(nh) };
          })
        );
      }

      if (activeConnection) {
        const mouseWorld = clientToWorld(e.clientX, e.clientY);
        setActiveConnection((prev) => (prev ? { ...prev, currentPt: mouseWorld } : null));

        const candidate = cardsRef.current.find(
          (c) =>
            c.id !== activeConnection.cardId &&
            mouseWorld.x >= c.x - 24 &&
            mouseWorld.x <= c.x + c.w + 24 &&
            mouseWorld.y >= c.y - 24 &&
            mouseWorld.y <= c.y + c.h + 24
        );
        setConnectionSnapTargetId(candidate?.id || null);
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      isPanningRef.current = false;

      if (isDraggingCardRef.current && dragInfoRef.current) {
        const beforeSnap = dragInfoRef.current.beforeSnapshot;
        isDraggingCardRef.current = false;
        dragInfoRef.current = null;
        persistCanvas(cardsRef.current, connectionsRef.current, beforeSnap);
      }

      if (isResizingRef.current && resizeInfoRef.current) {
        const beforeSnap = resizeInfoRef.current.beforeSnapshot;
        isResizingRef.current = false;
        resizeInfoRef.current = null;
        persistCanvas(cardsRef.current, connectionsRef.current, beforeSnap);
      }

      if (activeConnection) {
        const mouseWorld = clientToWorld(e.clientX, e.clientY);

        const targetCard = cardsRef.current.find(
          (c) =>
            c.id !== activeConnection.cardId &&
            mouseWorld.x >= c.x - 28 &&
            mouseWorld.x <= c.x + c.w + 28 &&
            mouseWorld.y >= c.y - 28 &&
            mouseWorld.y <= c.y + c.h + 28
        );

        if (targetCard) {
          const snapBefore = currentSnapshot();
          const targetSide = getClosestSide(targetCard, mouseWorld);
          const newConnection: CanvasConnection = {
            id: `edge-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            fromCard: activeConnection.cardId,
            fromSide: activeConnection.side,
            toCard: targetCard.id,
            toSide: targetSide,
            toEnd: 'arrow',
          };

          const nextConns = [...connectionsRef.current, newConnection];
          setConnections(nextConns);
          persistCanvas(cardsRef.current, nextConns, snapBefore);
        }

        setActiveConnection(null);
        setConnectionSnapTargetId(null);
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [activeConnection, clientToWorld, zoom, persistCanvas, snapToGrid, snapToObjects, snapCoord, currentSnapshot]);

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !editingCardId && !['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) {
        setIsSpacePressed(true);
        spacePressedRef.current = true;
      }

      if (editingCardId) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !isReadOnly) {
        if (selectedCardId) {
          const snapBefore = currentSnapshot();
          const nextCards = cardsRef.current.filter((c) => c.id !== selectedCardId);
          const nextConns = connectionsRef.current.filter(
            (conn) => conn.fromCard !== selectedCardId && conn.toCard !== selectedCardId
          );
          setCards(nextCards);
          setConnections(nextConns);
          setSelectedCardId(null);
          persistCanvas(nextCards, nextConns, snapBefore);
        } else if (selectedEdgeId) {
          const snapBefore = currentSnapshot();
          const nextConns = connectionsRef.current.filter((conn) => conn.id !== selectedEdgeId);
          setConnections(nextConns);
          setSelectedEdgeId(null);
          persistCanvas(cardsRef.current, nextConns, snapBefore);
        }
      } else if (e.key === 'Escape') {
        setSelectedCardId(null);
        setSelectedEdgeId(null);
        setEditingCardId(null);
        setContextMenu(null);
        setShowSettingsMenu(false);
        setShowColorPicker(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'd' && selectedCardId && !isReadOnly) {
        e.preventDefault();
        const target = cardsRef.current.find((c) => c.id === selectedCardId);
        if (target) duplicateCard(target);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setIsSpacePressed(false);
        spacePressedRef.current = false;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [selectedCardId, selectedEdgeId, editingCardId, isReadOnly, persistCanvas, handleUndo, handleRedo, currentSnapshot]);

  // Card Operations
  const updateCard = (id: string, updates: Partial<CanvasCard>, recordHistory = false) => {
    const snapBefore = recordHistory ? currentSnapshot() : undefined;
    const nextCards = cardsRef.current.map((c) => (c.id === id ? { ...c, ...updates } : c));
    setCards(nextCards);
    persistCanvas(nextCards, connectionsRef.current, snapBefore);
  };

  const deleteCard = (id: string) => {
    const snapBefore = currentSnapshot();
    const nextCards = cardsRef.current.filter((c) => c.id !== id);
    const nextConns = connectionsRef.current.filter((conn) => conn.fromCard !== id && conn.toCard !== id);
    setCards(nextCards);
    setConnections(nextConns);
    if (selectedCardId === id) setSelectedCardId(null);
    persistCanvas(nextCards, nextConns, snapBefore);
  };

  const duplicateCard = (card: CanvasCard) => {
    const snapBefore = currentSnapshot();
    const cloned: CanvasCard = {
      ...card,
      id: `${card.type}-${Date.now()}`,
      x: card.x + 20,
      y: card.y + 20,
    };
    const nextCards = [...cardsRef.current, cloned];
    setCards(nextCards);
    setSelectedCardId(cloned.id);
    persistCanvas(nextCards, connectionsRef.current, snapBefore);
  };

  // Creation Actions
  const addTextCard = (customWorldPos?: { x: number; y: number }) => {
    if (isReadOnly) return;
    const snapBefore = currentSnapshot();
    const center = customWorldPos || clientToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const newCard: CanvasCard = {
      id: `text-${Date.now()}`,
      type: 'text',
      x: snapCoord(center.x - 140),
      y: snapCoord(center.y - 80),
      w: 280,
      h: 160,
      content: '',
    };
    const nextCards = [...cardsRef.current, newCard];
    setCards(nextCards);
    setSelectedCardId(newCard.id);
    setEditingCardId(newCard.id);
    persistCanvas(nextCards, connectionsRef.current, snapBefore);
  };

  const addGroupCard = (customWorldPos?: { x: number; y: number }) => {
    if (isReadOnly) return;
    const snapBefore = currentSnapshot();
    const center = customWorldPos || clientToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const newCard: CanvasCard = {
      id: `group-${Date.now()}`,
      type: 'group',
      label: 'Group',
      x: snapCoord(center.x - 220),
      y: snapCoord(center.y - 160),
      w: 440,
      h: 320,
    };
    const nextCards = [...cardsRef.current, newCard];
    setCards(nextCards);
    setSelectedCardId(newCard.id);
    persistCanvas(nextCards, connectionsRef.current, snapBefore);
  };

  const addNoteCard = (noteId: string, customWorldPos?: { x: number; y: number }) => {
    if (isReadOnly) return;
    const note = notes.find((n) => n.id === noteId);
    if (!note) return;
    const snapBefore = currentSnapshot();
    const center = customWorldPos || clientToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const newCard: CanvasCard = {
      id: `file-${Date.now()}`,
      type: 'file',
      noteId: note.id,
      file: `${note.title}.md`,
      content: note.content,
      x: snapCoord(center.x - 160),
      y: snapCoord(center.y - 140),
      w: 320,
      h: 280,
    };
    const nextCards = [...cardsRef.current, newCard];
    setCards(nextCards);
    setSelectedCardId(newCard.id);
    setShowNotePicker(false);
    persistCanvas(nextCards, connectionsRef.current, snapBefore);
  };

  const addLinkCard = (customWorldPos?: { x: number; y: number }) => {
    if (isReadOnly || !linkInput.trim()) return;
    const snapBefore = currentSnapshot();
    const center = customWorldPos || clientToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const newCard: CanvasCard = {
      id: `link-${Date.now()}`,
      type: 'link',
      url: linkInput.trim(),
      x: snapCoord(center.x - 160),
      y: snapCoord(center.y - 80),
      w: 320,
      h: 160,
    };
    const nextCards = [...cardsRef.current, newCard];
    setCards(nextCards);
    setSelectedCardId(newCard.id);
    setLinkInput('');
    setShowLinkModal(false);
    persistCanvas(nextCards, connectionsRef.current, snapBefore);
  };

  const exportCanvasPng = () => {
    if (!cards.length) return;
    const pad = 60;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of cards) {
      if (c.x < minX) minX = c.x;
      if (c.x + c.w > maxX) maxX = c.x + c.w;
      if (c.y < minY) minY = c.y;
      if (c.y + c.h > maxY) maxY = c.y + c.h;
    }
    const w = Math.max(400, Math.ceil(maxX - minX + pad * 2));
    const h = Math.max(300, Math.ceil(maxY - minY + pad * 2));
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = w * scale;
    canvas.height = h * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const css = getComputedStyle(document.body);
    const bgBase = css.getPropertyValue('--bg-base').trim() || '#1e1e1e';
    const bgSurface = css.getPropertyValue('--bg-surface').trim() || '#262626';
    const borderCol = css.getPropertyValue('--border').trim() || '#333333';
    const textCol = css.getPropertyValue('--text').trim() || '#dadada';
    const textMuted = css.getPropertyValue('--text-muted').trim() || '#808080';

    ctx.scale(scale, scale);
    ctx.fillStyle = bgBase;
    ctx.fillRect(0, 0, w, h);
    ctx.translate(pad - minX, pad - minY);

    const cardMap = new Map(cards.map((c) => [c.id, c]));
    for (const conn of connections) {
      const from = cardMap.get(conn.fromCard);
      const to = cardMap.get(conn.toCard);
      if (!from || !to) continue;
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(from.x + from.w / 2, from.y + from.h / 2);
      ctx.lineTo(to.x + to.w / 2, to.y + to.h / 2);
      ctx.stroke();
    }

    const sorted = [...cards].sort((a, b) => (a.type === 'group' ? -1 : b.type === 'group' ? 1 : 0));
    for (const c of sorted) {
      const colorInfo = c.color && CANVAS_COLORS[c.color] ? CANVAS_COLORS[c.color] : null;
      ctx.fillStyle = c.type === 'group' ? 'rgba(255,255,255,0.03)' : bgSurface;
      ctx.strokeStyle = colorInfo ? colorInfo.border : borderCol;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(c.x, c.y, c.w, c.h, 8);
      ctx.fill();
      ctx.stroke();

      const label = c.type === 'group'
        ? (c.label || 'Group')
        : c.type === 'note' || c.type === 'file'
        ? (notes.find((n) => n.id === c.noteId)?.title || c.file || 'Note')
        : c.type === 'link'
        ? (c.url || 'Link')
        : (c.content || '');
      ctx.fillStyle = c.type === 'group' ? textMuted : textCol;
      ctx.font = '13px sans-serif';
      ctx.fillText(label.slice(0, 60), c.x + 12, c.y + 24, Math.max(40, c.w - 24));
    }

    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, 'flint-canvas.png');
    }, 'image/png');
  };

  // JSON Canvas 1.0 Spec Import & Export
  const exportToCanvasFile = () => {
    const jsonNodes: JSONCanvasNode[] = cards.map((c) => {
      if (c.type === 'group') {
        return {
          id: c.id,
          type: 'group',
          x: c.x,
          y: c.y,
          width: c.w,
          height: c.h,
          label: c.label || 'Group',
          color: c.color,
        };
      }
      if (c.type === 'file' || c.type === 'note') {
        const note = notes.find((n) => n.id === c.noteId);
        return {
          id: c.id,
          type: 'file',
          file: c.file || (note ? `${note.title}.md` : 'Note.md'),
          x: c.x,
          y: c.y,
          width: c.w,
          height: c.h,
          color: c.color,
        };
      }
      if (c.type === 'link') {
        return {
          id: c.id,
          type: 'link',
          url: c.url || '',
          x: c.x,
          y: c.y,
          width: c.w,
          height: c.h,
          color: c.color,
        };
      }
      return {
        id: c.id,
        type: 'text',
        text: c.content || '',
        x: c.x,
        y: c.y,
        width: c.w,
        height: c.h,
        color: c.color,
      };
    });

    const jsonEdges: JSONCanvasEdge[] = connections.map((conn) => ({
      id: conn.id,
      fromNode: conn.fromCard,
      fromSide: conn.fromSide,
      fromEnd: conn.fromEnd || 'none',
      toNode: conn.toCard,
      toSide: conn.toSide,
      toEnd: conn.toEnd || 'arrow',
      color: conn.color,
      label: conn.label,
    }));

    const canvasData: JSONCanvasData = {
      nodes: jsonNodes,
      edges: jsonEdges,
    };

    const blob = new Blob([JSON.stringify(canvasData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `canvas-${Date.now()}.canvas`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(event.target?.result as string) as JSONCanvasData;
        if (!parsed || !Array.isArray(parsed.nodes)) return;
        const snapBefore = currentSnapshot();

        const importedCards: CanvasCard[] = parsed.nodes.map((n) => {
          if (n.type === 'group') {
            return {
              id: n.id,
              type: 'group',
              label: n.label || 'Group',
              x: n.x,
              y: n.y,
              w: n.width,
              h: n.height,
              color: n.color,
            };
          }
          if (n.type === 'file') {
            const matched = notes.find((note) => note.title === n.file?.replace(/\.md$/, ''));
            return {
              id: n.id,
              type: 'file',
              file: n.file,
              noteId: matched?.id,
              content: matched?.content || `Referenced: ${n.file}`,
              x: n.x,
              y: n.y,
              w: n.width,
              h: n.height,
              color: n.color,
            };
          }
          if (n.type === 'link') {
            return {
              id: n.id,
              type: 'link',
              url: n.url || '',
              x: n.x,
              y: n.y,
              w: n.width,
              h: n.height,
              color: n.color,
            };
          }
          return {
            id: n.id,
            type: 'text',
            content: n.text || '',
            x: n.x,
            y: n.y,
            w: n.width,
            h: n.height,
            color: n.color,
          };
        });

        const importedEdges: CanvasConnection[] = (parsed.edges || []).map((edge) => ({
          id: edge.id,
          fromCard: edge.fromNode,
          toCard: edge.toNode,
          fromSide: edge.fromSide || 'right',
          toSide: edge.toSide || 'left',
          fromEnd: edge.fromEnd,
          toEnd: edge.toEnd || 'arrow',
          color: edge.color,
          label: edge.label,
        }));

        setCards(importedCards);
        setConnections(importedEdges);
        persistCanvas(importedCards, importedEdges, snapBefore);
        setTimeout(fitToContent, 100);
      } catch {
        alert('Could not parse .canvas JSON file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const cardMap = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const selectedCard = useMemo(() => cards.find((c) => c.id === selectedCardId), [cards, selectedCardId]);

  const groupCards = useMemo(() => cards.filter((c) => c.type === 'group'), [cards]);
  const contentCards = useMemo(() => cards.filter((c) => c.type !== 'group'), [cards]);

  const filteredNotes = useMemo(() => {
    if (!noteSearch.trim()) return notes;
    const q = noteSearch.toLowerCase();
    return notes.filter((n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q));
  }, [notes, noteSearch]);

  // Compute screen coordinates for floating selected node toolbar (directly above selected node)
  const selectedNodeToolbarPos = useMemo(() => {
    if (!selectedCard) return null;
    const screenX = selectedCard.x * zoom + pan.x + (selectedCard.w * zoom) / 2;
    const screenY = selectedCard.y * zoom + pan.y - 36;
    return {
      left: Math.max(160, Math.min(window.innerWidth - 160, screenX)),
      top: Math.max(16, screenY),
    };
  }, [selectedCard, pan, zoom]);

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleContainerMouseDown}
      onDoubleClick={handleContainerDoubleClick}
      onContextMenu={handleContextMenu}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'var(--bg-base, #1e1e1e)',
        backgroundImage: `radial-gradient(circle, var(--border-light, rgba(128, 128, 128, 0.35)) ${Math.max(1, Math.min(1.5, zoom))}px, transparent ${Math.max(1, Math.min(1.5, zoom))}px)`,
        backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        overflow: 'hidden',
        userSelect: 'none',
        zIndex: 50,
        cursor: isSpacePressed ? 'grab' : 'default',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif',
      }}
    >
      {/* TOP-RIGHT VERTICAL CANVAS CONTROLS */}
      <div
        data-interactive="true"
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          zIndex: 60,
        }}
      >
        {/* Close Canvas */}
        <div style={controlGroupStyle}>
          <button
            onClick={() => dispatch({ type: 'TOGGLE_CANVAS_VIEW' })}
            title="Close Canvas (Esc)"
            style={controlItemStyle}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = '#dadada';
              e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.06)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = '#999';
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Settings Gear */}
        <div style={{ position: 'relative' }}>
          <div style={controlGroupStyle}>
            <button
              onClick={() => setShowSettingsMenu((s) => !s)}
              title="Canvas settings"
              style={{
                ...controlItemStyle,
                color: showSettingsMenu ? ACCENT_COLOR : '#999',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = showSettingsMenu ? ACCENT_COLOR : '#dadada';
                e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.06)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = showSettingsMenu ? ACCENT_COLOR : '#999';
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
            >
              <Settings size={15} />
            </button>
          </div>

          {showSettingsMenu && (
            <div
              style={{
                position: 'absolute',
                top: 0,
                right: 40,
                width: 190,
                backgroundColor: 'var(--bg-elevated, #262626)',
                border: '1px solid var(--border, #3c3c3c)',
                borderRadius: 8,
                boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                padding: 4,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                zIndex: 80,
              }}
            >
              <button
                onClick={() => setSnapToGrid((v) => !v)}
                style={settingsItemStyle}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Grid size={14} /> Snap to grid
                </span>
                {snapToGrid && <Check size={14} color="#dadada" />}
              </button>
              <button
                onClick={() => setSnapToObjects((v) => !v)}
                style={settingsItemStyle}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Magnet size={14} /> Snap to objects
                </span>
                {snapToObjects && <Check size={14} color="#dadada" />}
              </button>
              <button
                onClick={() => setIsReadOnly((v) => !v)}
                style={settingsItemStyle}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Lock size={14} /> Read-only
                </span>
                {isReadOnly && <Check size={14} color="#dadada" />}
              </button>
            </div>
          )}
        </div>

        {/* Zoom Controls Group */}
        <div style={controlGroupStyle}>
          <button
            onClick={zoomIn}
            title="Zoom in"
            style={{ ...controlItemStyle, borderBottom: '1px solid #303030' }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = '#dadada';
              e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.06)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = '#999';
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            <Plus size={15} />
          </button>
          <button
            onClick={resetView}
            title={`Reset zoom (${Math.round(zoom * 100)}%)`}
            style={{ ...controlItemStyle, borderBottom: '1px solid #303030' }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = '#dadada';
              e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.06)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = '#999';
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            <RotateCcw size={14} />
          </button>
          <button
            onClick={fitToContent}
            title="Zoom to fit"
            style={{ ...controlItemStyle, borderBottom: '1px solid #303030' }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = '#dadada';
              e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.06)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = '#999';
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            <Maximize2 size={14} />
          </button>
          <button
            onClick={zoomOut}
            title="Zoom out"
            style={controlItemStyle}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = '#dadada';
              e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.06)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = '#999';
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            <Minus size={15} />
          </button>
        </div>

        {/* Undo / Redo Group */}
        <div style={controlGroupStyle}>
          <button
            onClick={handleUndo}
            disabled={history.length === 0}
            title="Undo (Ctrl+Z)"
            style={{
              ...controlItemStyle,
              borderBottom: '1px solid #303030',
              color: history.length === 0 ? '#555' : '#999',
              cursor: history.length === 0 ? 'default' : 'pointer',
            }}
          >
            <Undo2 size={14} />
          </button>
          <button
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            title="Redo (Ctrl+Shift+Z)"
            style={{
              ...controlItemStyle,
              color: redoStack.length === 0 ? '#555' : '#999',
              cursor: redoStack.length === 0 ? 'default' : 'pointer',
            }}
          >
            <Redo2 size={14} />
          </button>
        </div>
      </div>
      {/* TRANSFORMED WORLD LAYER (Direct 1:1 Canvas World Coordinates) */}
      <div
        id="canvas-background-layer"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: '100%',
          height: '100%',
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          transformOrigin: '0 0',
          willChange: 'transform',
        }}
      >
        {/* SVG CONNECTIONS & ARROWS LAYER */}
        <svg
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            overflow: 'visible',
            zIndex: 10,
          }}
        >
          {connections.map((conn) => {
            const fromCard = cardMap.get(conn.fromCard);
            const toCard = cardMap.get(conn.toCard);
            if (!fromCard || !toCard) return null;

            const a = getSidePoint(fromCard, conn.fromSide);
            const l = getSidePoint(toCard, conn.toSide);
            const hasFromArrow = conn.fromEnd === 'arrow';
            const hasToArrow = conn.toEnd !== 'none';

            const s = hasFromArrow ? offsetFromSide(a, conn.fromSide, 5) : a;
            const c = hasToArrow ? offsetFromSide(l, conn.toSide, 5) : l;

            const pathD = createBezierCurve(s, conn.fromSide, c, conn.toSide);
            const mid = getBezierMidpoint(s, conn.fromSide, c, conn.toSide);
            const isSelected = selectedEdgeId === conn.id;
            const isHovered = hoveredEdgeId === conn.id;
            const colorObj = resolveColor(conn.color, DEFAULT_EDGE_COLOR);
            const lineColor = isSelected ? ACCENT_COLOR : colorObj.border;

            return (
              <g
                key={conn.id}
                style={{ pointerEvents: 'auto' }}
                onMouseEnter={() => setHoveredEdgeId(conn.id)}
                onMouseLeave={() => setHoveredEdgeId(null)}
              >
                <path
                  d={pathD}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={18}
                  style={{ cursor: 'pointer' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedEdgeId(conn.id);
                    setSelectedCardId(null);
                  }}
                />
                <path
                  d={pathD}
                  fill="none"
                  stroke={lineColor}
                  strokeWidth={isSelected ? 3 : isHovered ? 3.5 : 1.75}
                  style={{ cursor: 'pointer', transition: 'stroke-width 0.1s ease-out' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedEdgeId(conn.id);
                    setSelectedCardId(null);
                  }}
                />
                {hasFromArrow && (
                  <g
                    transform={`translate(${a.x}, ${a.y}) rotate(${getArrowRotation(conn.fromSide)})`}
                    style={{ pointerEvents: 'none' }}
                  >
                    <polygon points="0,0 5,8 -5,8" fill={lineColor} />
                  </g>
                )}
                {hasToArrow && (
                  <g
                    transform={`translate(${l.x}, ${l.y}) rotate(${getArrowRotation(conn.toSide)})`}
                    style={{ pointerEvents: 'none' }}
                  >
                    <polygon points="0,0 5,8 -5,8" fill={lineColor} />
                  </g>
                )}
                {conn.label && (
                  <g
                    transform={`translate(${mid.x}, ${mid.y})`}
                    style={{ cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedEdgeId(conn.id);
                    }}
                  >
                    <rect
                      x={-((conn.label.length * 7 + 16) / 2)}
                      y={-12}
                      width={conn.label.length * 7 + 16}
                      height={24}
                      rx={4}
                      fill="var(--bg-surface, #1e1e1e)"
                      stroke={isSelected ? ACCENT_COLOR : lineColor}
                      strokeWidth={1}
                    />
                    <text
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fill="var(--text, #dadada)"
                      fontSize={12}
                      fontWeight={500}
                    >
                      {conn.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {activeConnection && (
            (() => {
              const fromCard = cardMap.get(activeConnection.cardId);
              if (!fromCard) return null;
              const p1 = getSidePoint(fromCard, activeConnection.side);
              const pathD = createBezierCurve(p1, activeConnection.side, activeConnection.currentPt, null);
              return (
                <path
                  d={pathD}
                  fill="none"
                  stroke={ACCENT_COLOR}
                  strokeWidth={2}
                />
              );
            })()
          )}
        </svg>

        {/* 1. GROUPS LAYER */}
        {groupCards.map((card) => {
          const col = resolveColor(card.color, '#404040');
          const isSelected = selectedCardId === card.id;
          const borderCol = isSelected ? (col.isThemed ? col.border : ACCENT_COLOR) : col.border;

          return (
            <div
              key={card.id}
              data-canvas-node="true"
              onMouseDown={(e) => handleCardMouseDown(e, card)}
              style={{
                position: 'absolute',
                left: card.x,
                top: card.y,
                width: card.w,
                height: card.h,
                backgroundColor: col.bg,
                border: `${isSelected ? 1.5 : 1}px solid ${borderCol}`,
                borderRadius: 8,
                zIndex: 5,
                boxSizing: 'border-box',
                cursor: isReadOnly ? 'default' : 'grab',
              }}
            >
              {/* Group Label pill above top-left */}
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: -6,
                  transform: 'translateY(-100%)',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                {editingCardId === card.id ? (
                  <input
                    type="text"
                    value={card.label || ''}
                    autoFocus
                    onChange={(e) => updateCard(card.id, { label: e.target.value })}
                    onBlur={() => setEditingCardId(null)}
                    onKeyDown={(e) => e.key === 'Enter' && setEditingCardId(null)}
                    style={{
                      background: '#262626',
                      border: `1px solid ${ACCENT_COLOR}`,
                      borderRadius: 4,
                      color: '#dadada',
                      fontSize: 12,
                      fontWeight: 600,
                      padding: '2px 8px',
                      outline: 'none',
                    }}
                  />
                ) : (
                  <span
                    onDoubleClick={(e) => {
                      if (isReadOnly) return;
                      e.stopPropagation();
                      setEditingCardId(card.id);
                    }}
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      color: col.isThemed ? '#1e1e1e' : '#ccc',
                      backgroundColor: col.isThemed ? col.border : '#303030',
                      padding: '2px 8px',
                      borderRadius: 4,
                      cursor: isReadOnly ? 'default' : 'text',
                    }}
                  >
                    {card.label || 'Group'}
                  </span>
                )}
              </div>

              {isSelected && !isReadOnly && renderResizeHandles(card, handleResizeMouseDown)}
            </div>
          );
        })}

        {/* 2. CARDS LAYER */}
        {contentCards.map((card) => {
          const col = resolveColor(card.color, DEFAULT_BORDER);
          const isSelected = selectedCardId === card.id;
          const isHovered = hoveredCardId === card.id;
          const isSnapTarget = connectionSnapTargetId === card.id;
          const isEditing = editingCardId === card.id;

          const activeBorderColor = isSnapTarget
            ? ACCENT_COLOR
            : isSelected
            ? (col.isThemed ? col.border : ACCENT_COLOR)
            : col.border;

          return (
            <div
              key={card.id}
              data-canvas-node="true"
              onMouseEnter={() => setHoveredCardId(card.id)}
              onMouseLeave={() => setHoveredCardId(null)}
              onMouseDown={(e) => handleCardMouseDown(e, card)}
              style={{
                position: 'absolute',
                left: card.x,
                top: card.y,
                width: card.w,
                height: card.h,
                backgroundColor: 'var(--bg-surface, #242424)',
                border: `${isSelected || isSnapTarget ? 1.5 : 1}px solid ${activeBorderColor}`,
                borderRadius: 8,
                display: 'flex',
                flexDirection: 'column',
                zIndex: isSelected ? 30 : 20,
                boxSizing: 'border-box',
              }}
            >
              {/* External Label Above File/Link Cards */}
              {(card.type === 'file' || card.type === 'link') && (
                <div
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: -4,
                    transform: 'translateY(-100%)',
                    maxWidth: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 12,
                    color: isSelected ? '#bbb' : '#777',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {card.type === 'file' ? (
                    <>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {(card.file || 'Untitled').replace(/\.md$/, '')}
                      </span>
                      {card.noteId && (isHovered || isSelected) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            dispatch({ type: 'OPEN_TAB', payload: card.noteId! });
                            dispatch({ type: 'TOGGLE_CANVAS_VIEW' });
                          }}
                          title="Open note"
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#888',
                            cursor: 'pointer',
                            padding: 2,
                            display: 'flex',
                            alignItems: 'center',
                          }}
                        >
                          <ExternalLink size={11} />
                        </button>
                      )}
                    </>
                  ) : (
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{card.url}</span>
                  )}
                </div>
              )}

              {/* Card Body */}
              <div
                style={{
                  flex: 1,
                  padding: '12px 14px',
                  overflowY: 'auto',
                  fontSize: 13,
                  lineHeight: 1.55,
                  color: 'var(--text, #dadada)',
                  borderRadius: 7,
                  backgroundColor: col.isThemed ? col.bg : 'transparent',
                  userSelect: isEditing ? 'text' : 'none',
                  cursor: isEditing ? 'text' : isReadOnly ? 'default' : 'grab',
                }}
              >
                {card.type === 'link' ? (
                  <a
                    href={card.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      color: ACCENT_COLOR,
                      textDecoration: 'underline',
                      fontWeight: 500,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      wordBreak: 'break-all',
                    }}
                  >
                    <ExternalLink size={12} /> {card.url}
                  </a>
                ) : isEditing ? (
                  <textarea
                    value={card.content || ''}
                    autoFocus
                    placeholder="Type here..."
                    onChange={(e) => updateCard(card.id, { content: e.target.value })}
                    onBlur={() => setEditingCardId(null)}
                    style={{
                      width: '100%',
                      height: '100%',
                      background: 'transparent',
                      border: 'none',
                      outline: 'none',
                      color: 'var(--text, #dadada)',
                      fontSize: 13,
                      fontFamily: 'inherit',
                      resize: 'none',
                      lineHeight: 1.55,
                    }}
                  />
                ) : (
                  <div
                    onDoubleClick={() => !isReadOnly && card.type === 'text' && setEditingCardId(card.id)}
                    className="prose prose-invert max-w-none"
                    style={{ fontSize: 13, minHeight: '100%' }}
                  >
                    {card.type === 'file' && (
                      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text, #e6e6e6)', marginBottom: 6 }}>
                        {(card.file || 'Untitled').replace(/\.md$/, '')}
                      </div>
                    )}
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {card.content || ''}
                    </ReactMarkdown>
                  </div>
                )}
              </div>

              {/* 4 Connection Ports (Shown on Hover or Selection) */}
              {!isReadOnly &&
                (isHovered || isSelected) &&
                (['top', 'right', 'bottom', 'left'] as CanvasSide[]).map((side) => (
                  <div
                    key={side}
                    data-connection-port="true"
                    onMouseDown={(e) => handlePortMouseDown(e, card.id, side)}
                    style={{
                      position: 'absolute',
                      ...getPortStyle(side),
                      width: 12,
                      height: 12,
                      borderRadius: '50%',
                      backgroundColor: ACCENT_COLOR,
                      border: `2px solid ${DEFAULT_BORDER}`,
                      cursor: 'crosshair',
                      zIndex: 35,
                      transform: 'translate(-50%, -50%)',
                    }}
                  />
                ))}

              {isSelected && !isReadOnly && renderResizeHandles(card, handleResizeMouseDown)}
            </div>
          );
        })}
      </div>
      {/* SELECTED NODE FLOATING ACTION BAR (Positioned directly above node) */}
      {selectedCard && selectedNodeToolbarPos && !isReadOnly && (
        <div
          data-interactive="true"
          style={{
            position: 'absolute',
            top: selectedNodeToolbarPos.top,
            left: selectedNodeToolbarPos.left,
            transform: 'translate(-50%, -100%)',
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            background: 'var(--bg-elevated, #262626)',
            padding: '3px 5px',
            borderRadius: 6,
            border: '1px solid var(--border, #3c3c3c)',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
            zIndex: 70,
          }}
        >
          <button
            onClick={() => deleteCard(selectedCard.id)}
            title="Delete (Del)"
            style={nodeToolbarBtnStyle}
          >
            <Trash2 size={14} />
          </button>

          {/* Color Palette Popover Trigger */}
          <div style={{ position: 'relative' }}>
            <button
              onClick={() => setShowColorPicker((v) => !v)}
              title="Set color"
              style={{
                ...nodeToolbarBtnStyle,
                color: selectedCard.color && CANVAS_COLORS[selectedCard.color]
                  ? CANVAS_COLORS[selectedCard.color].border
                  : '#999',
              }}
            >
              <Palette size={14} />
            </button>

            {showColorPicker && (
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  marginTop: 6,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  background: 'var(--bg-elevated, #262626)',
                  border: '1px solid var(--border, #3c3c3c)',
                  borderRadius: 6,
                  padding: '6px 8px',
                  boxShadow: '0 6px 16px rgba(0,0,0,0.45)',
                  zIndex: 90,
                }}
              >
                <button
                  onClick={() => {
                    updateCard(selectedCard.id, { color: undefined }, true);
                    setShowColorPicker(false);
                  }}
                  title="Default"
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: '50%',
                    backgroundColor: '#3c3c3c',
                    border: !selectedCard.color ? '2px solid #dadada' : 'none',
                    cursor: 'pointer',
                  }}
                />
                {Object.entries(CANVAS_COLORS).map(([key, col]) => (
                  <button
                    key={key}
                    onClick={() => {
                      updateCard(selectedCard.id, { color: key }, true);
                      setShowColorPicker(false);
                    }}
                    title={col.label}
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: '50%',
                      backgroundColor: col.border,
                      border: selectedCard.color === key ? '2px solid #dadada' : 'none',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          <button
            onClick={() => zoomToRect(selectedCard.x, selectedCard.y, selectedCard.w, selectedCard.h, 1.4)}
            title="Zoom to selection"
            style={nodeToolbarBtnStyle}
          >
            <Scan size={14} />
          </button>

          {(selectedCard.type === 'text' || selectedCard.type === 'group') && (
            <button
              onClick={() => setEditingCardId(editingCardId === selectedCard.id ? null : selectedCard.id)}
              title={editingCardId === selectedCard.id ? 'Done editing' : 'Edit'}
              style={{
                ...nodeToolbarBtnStyle,
                color: editingCardId === selectedCard.id ? ACCENT_COLOR : '#999',
              }}
            >
              {editingCardId === selectedCard.id ? <Eye size={14} /> : <Edit3 size={14} />}
            </button>
          )}

          <button
            onClick={() => duplicateCard(selectedCard)}
            title="Duplicate (Ctrl+D)"
            style={nodeToolbarBtnStyle}
          >
            <Copy size={14} />
          </button>
        </div>
      )}

      {/* SELECTED EDGE CONTEXT TOOLBAR */}
      {selectedEdgeId && !isReadOnly && (
        <div
          data-interactive="true"
          style={{
            position: 'absolute',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            background: '#262626',
            padding: '5px 10px',
            borderRadius: 6,
            border: '1px solid #3c3c3c',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
            zIndex: 70,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, paddingRight: 8, borderRight: '1px solid #3c3c3c' }}>
            <button
              onClick={() => {
                const snapBefore = currentSnapshot();
                const next = connectionsRef.current.map((c) => (c.id === selectedEdgeId ? { ...c, color: undefined } : c));
                setConnections(next);
                persistCanvas(cardsRef.current, next, snapBefore);
              }}
              title="Default color"
              style={{
                width: 14,
                height: 14,
                borderRadius: '50%',
                backgroundColor: DEFAULT_EDGE_COLOR,
                border: 'none',
                cursor: 'pointer',
              }}
            />
            {Object.entries(CANVAS_COLORS).map(([key, col]) => (
              <button
                key={key}
                onClick={() => {
                  const snapBefore = currentSnapshot();
                  const next = connectionsRef.current.map((c) => (c.id === selectedEdgeId ? { ...c, color: key } : c));
                  setConnections(next);
                  persistCanvas(cardsRef.current, next, snapBefore);
                }}
                title={col.label}
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: '50%',
                  backgroundColor: col.border,
                  border: 'none',
                  cursor: 'pointer',
                }}
              />
            ))}
          </div>

          <button
            onClick={() => {
              const currentConn = connectionsRef.current.find((c) => c.id === selectedEdgeId);
              const label = prompt('Enter edge label:', currentConn?.label || '');
              if (label !== null) {
                const snapBefore = currentSnapshot();
                const next = connectionsRef.current.map((c) => (c.id === selectedEdgeId ? { ...c, label } : c));
                setConnections(next);
                persistCanvas(cardsRef.current, next, snapBefore);
              }
            }}
            style={{
              background: 'rgba(255,255,255,0.06)',
              border: 'none',
              color: '#dadada',
              fontSize: 12,
              padding: '3px 8px',
              borderRadius: 4,
              cursor: 'pointer',
            }}
          >
            Edit Label
          </button>

          <button
            onClick={() => {
              const snapBefore = currentSnapshot();
              const next = connectionsRef.current.filter((c) => c.id !== selectedEdgeId);
              setConnections(next);
              setSelectedEdgeId(null);
              persistCanvas(cardsRef.current, next, snapBefore);
            }}
            title="Delete Connection"
            style={{
              background: 'none',
              border: 'none',
              color: '#fb464c',
              cursor: 'pointer',
              padding: 4,
              borderRadius: 4,
            }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      )}
      {/* FLOATING BOTTOM CARD MENU (Icon-Only Minimal Dock) */}
      {!isReadOnly && (
        <div
          data-interactive="true"
          style={{
            position: 'absolute',
            bottom: 14,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'stretch',
            background: 'var(--bg-elevated, #262626)',
            borderRadius: 6,
            border: '1px solid var(--border, #3c3c3c)',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
            zIndex: 60,
          }}
        >
          <button onClick={() => addTextCard()} title="Add card" style={dockIconBtnStyle}>
            <StickyNote size={18} />
          </button>

          <button onClick={() => setShowNotePicker(true)} title="Add note from vault" style={dockIconBtnStyle}>
            <FileText size={18} />
          </button>

          <button onClick={() => addGroupCard()} title="Add group" style={dockIconBtnStyle}>
            <Square size={18} />
          </button>

          <button onClick={() => setShowLinkModal(true)} title="Add web page" style={dockIconBtnStyle}>
            <Link2 size={18} />
          </button>

          <div style={{ width: 1, backgroundColor: '#3c3c3c' }} />

          <button onClick={() => fileInputRef.current?.click()} title="Import .canvas file" style={dockIconBtnStyle}>
            <Upload size={17} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".canvas,.json"
            onChange={handleImportFile}
            style={{ display: 'none' }}
          />

          <button onClick={exportToCanvasFile} title="Export .canvas file" style={dockIconBtnStyle}>
            <Download size={17} />
          </button>
          <button onClick={exportCanvasPng} title="Export PNG" style={dockIconBtnStyle}>
            <ImageDown size={17} />
          </button>
        </div>
      )}

      {/* RIGHT-CLICK CONTEXT MENU */}
      {contextMenu && (
        <div
          data-interactive="true"
          style={{
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            background: 'var(--bg-elevated, #262626)',
            border: '1px solid var(--border, #3c3c3c)',
            borderRadius: 6,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
            padding: 4,
            zIndex: 120,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            minWidth: 180,
          }}
        >
          {!isReadOnly && (
            <>
              <button
                onClick={() => {
                  addTextCard({ x: contextMenu.worldX, y: contextMenu.worldY });
                  setContextMenu(null);
                }}
                style={contextMenuItemStyle}
              >
                <StickyNote size={14} /> Add card
              </button>
              <button
                onClick={() => {
                  setShowNotePicker(true);
                  setContextMenu(null);
                }}
                style={contextMenuItemStyle}
              >
                <FileText size={14} /> Add note from vault
              </button>
              <button
                onClick={() => {
                  addGroupCard({ x: contextMenu.worldX, y: contextMenu.worldY });
                  setContextMenu(null);
                }}
                style={contextMenuItemStyle}
              >
                <Square size={14} /> Add group
              </button>
              <button
                onClick={() => {
                  setShowLinkModal(true);
                  setContextMenu(null);
                }}
                style={contextMenuItemStyle}
              >
                <Link2 size={14} /> Add web page
              </button>
              <div style={{ height: 1, backgroundColor: '#3c3c3c', margin: '4px 0' }} />
            </>
          )}
          <button
            onClick={() => {
              fitToContent();
              setContextMenu(null);
            }}
            style={contextMenuItemStyle}
          >
            <Maximize2 size={14} /> Zoom to fit
          </button>
          <button
            onClick={() => {
              resetView();
              setContextMenu(null);
            }}
            style={contextMenuItemStyle}
          >
            <RotateCcw size={14} /> Reset zoom
          </button>
        </div>
      )}

      {/* NOTE PICKER MODAL */}
      {showNotePicker && (
        <div
          onClick={() => setShowNotePicker(false)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 440,
              maxHeight: 500,
              backgroundColor: '#202020',
              borderRadius: 8,
              border: '1px solid #3c3c3c',
              boxShadow: '0 16px 40px rgba(0,0,0,0.6)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #303030', display: 'flex', gap: 10, alignItems: 'center' }}>
              <Search size={16} color="#888" />
              <input
                type="text"
                placeholder="Search notes to add to canvas..."
                autoFocus
                value={noteSearch}
                onChange={(e) => setNoteSearch(e.target.value)}
                style={{
                  width: '100%',
                  background: 'none',
                  border: 'none',
                  outline: 'none',
                  color: '#dadada',
                  fontSize: 14,
                }}
              />
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: 6 }}>
              {filteredNotes.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: '#777', fontSize: 13 }}>
                  No matching notes in vault.
                </div>
              ) : (
                filteredNotes.map((note) => (
                  <div
                    key={note.id}
                    onClick={() => addNoteCard(note.id)}
                    style={{
                      padding: '10px 14px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      color: '#dadada',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.06)')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <FileText size={15} color="#888" />
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#dadada' }}>{note.title}</div>
                      <div style={{ fontSize: 11, color: '#777', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 360 }}>
                        {note.content.substring(0, 60)}...
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* WEB LINK MODAL */}
      {showLinkModal && (
        <div
          onClick={() => setShowLinkModal(false)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 400,
              backgroundColor: '#202020',
              borderRadius: 8,
              border: '1px solid #3c3c3c',
              padding: 20,
              boxShadow: '0 16px 40px rgba(0,0,0,0.6)',
            }}
          >
            <h3 style={{ fontSize: 15, fontWeight: 600, color: '#dadada', marginBottom: 12 }}>Add Web Page</h3>
            <input
              type="text"
              placeholder="https://example.com"
              value={linkInput}
              autoFocus
              onChange={(e) => setLinkInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addLinkCard()}
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                background: '#161616',
                border: '1px solid #3c3c3c',
                color: '#dadada',
                fontSize: 13,
                outline: 'none',
                marginBottom: 16,
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                onClick={() => setShowLinkModal(false)}
                style={{
                  background: 'none',
                  border: '1px solid #3c3c3c',
                  color: '#999',
                  padding: '6px 14px',
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                onClick={() => addLinkCard()}
                style={{
                  background: ACCENT_COLOR,
                  border: 'none',
                  color: '#fff',
                  fontWeight: 600,
                  padding: '6px 16px',
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                Add Link
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Port Position Styling
function getPortStyle(side: CanvasSide): React.CSSProperties {
  switch (side) {
    case 'top':    return { top: 0, left: '50%' };
    case 'bottom': return { top: '100%', left: '50%' };
    case 'left':   return { top: '50%', left: 0 };
    case 'right':  return { top: '50%', left: '100%' };
  }
}

// Invisible edge & corner resize hitboxes (no visible corner squares)
function renderResizeHandles(
  card: CanvasCard,
  onHandleStart: (e: React.MouseEvent, card: CanvasCard, handle: string) => void
) {
  const handles = [
    { h: 'n', style: { top: -5, left: 6, right: 6, height: 10, cursor: 'ns-resize' } },
    { h: 's', style: { bottom: -5, left: 6, right: 6, height: 10, cursor: 'ns-resize' } },
    { h: 'w', style: { left: -5, top: 6, bottom: 6, width: 10, cursor: 'ew-resize' } },
    { h: 'e', style: { right: -5, top: 6, bottom: 6, width: 10, cursor: 'ew-resize' } },
    { h: 'nw', style: { top: -5, left: -5, width: 12, height: 12, cursor: 'nwse-resize' } },
    { h: 'ne', style: { top: -5, right: -5, width: 12, height: 12, cursor: 'nesw-resize' } },
    { h: 'se', style: { bottom: -5, right: -5, width: 12, height: 12, cursor: 'nwse-resize' } },
    { h: 'sw', style: { bottom: -5, left: -5, width: 12, height: 12, cursor: 'nesw-resize' } },
  ];

  return handles.map(({ h, style }) => (
    <div
      key={h}
      data-resize-handle={h}
      onMouseDown={(e) => onHandleStart(e, card, h)}
      style={{
        position: 'absolute',
        ...style,
        zIndex: 38,
      }}
    />
  ));
}

const controlGroupStyle: React.CSSProperties = {
  borderRadius: 6,
  backgroundColor: 'var(--bg-elevated, #262626)',
  border: '1px solid var(--border, #3c3c3c)',
  boxShadow: '0 2px 8px rgba(0, 0, 0, 0.2)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

const controlItemStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--text-muted, #999)',
  cursor: 'pointer',
  padding: 8,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const settingsItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '7px 10px',
  fontSize: 13,
  color: 'var(--text, #dadada)',
  background: 'none',
  border: 'none',
  borderRadius: 4,
  cursor: 'pointer',
  width: '100%',
  textAlign: 'left',
};

const nodeToolbarBtnStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: 'var(--text-muted, #999)',
  cursor: 'pointer',
  padding: 5,
  borderRadius: 4,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const dockIconBtnStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: 'var(--text-muted, #999)',
  cursor: 'pointer',
  padding: '8px 10px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const contextMenuItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '7px 12px',
  fontSize: 13,
  color: 'var(--text, #dadada)',
  background: 'none',
  border: 'none',
  borderRadius: 4,
  cursor: 'pointer',
  textAlign: 'left',
  width: '100%',
};
