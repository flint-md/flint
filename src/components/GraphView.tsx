import { useEffect, useRef, useCallback, useState } from 'react';
import { useStore } from '../store';
import {
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Play,
  Pause,
  Search,
  Settings,
  ChevronDown,
  ChevronRight,
  Plus,
  Sparkles,
  Maximize2,
  ImageDown,
  FileCode2
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { downloadBlob } from '../utils/export';

type NodeKind = 'note' | 'tag' | 'unresolved';

interface GNode {
  id: string;
  title: string;
  kind: NodeKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  conns: number;
  group: string;
  tags: string[];
  createdAt: number;
  hoverAlpha: number;
  hoverScale: number;
}

interface GEdge {
  from: string;
  to: string;
  hoverAlpha: number;
}

interface ColorGroupRule {
  id: string;
  query: string;
  color: string;
}

const DEFAULT_GROUP_COLORS = ['#fb464c', '#e9973f', '#e0de71', '#44cf6e', '#53dfdd', '#3b82f6', '#a882ff'];

function graphSettingsKey(vaultId: string | null) {
  return `flint-graph-settings-v3-${vaultId || 'default'}`;
}

function matchesNodeQuery(n: GNode, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return false;
  if (q.startsWith('tag:') || q.startsWith('#')) {
    const targetTag = q.replace(/^tag:/, '');
    const normalized = targetTag.startsWith('#') ? targetTag : `#${targetTag}`;
    return n.tags.some((tg) => tg.toLowerCase() === normalized) || n.title.toLowerCase() === normalized;
  }
  if (q.startsWith('path:')) {
    const pathQ = q.replace(/^path:/, '');
    return n.group.toLowerCase().includes(pathQ);
  }
  return n.title.toLowerCase().includes(q) || n.group.toLowerCase().includes(q);
}

interface GraphSettingsState {
  localGraph: boolean;
  localDepth: number;
  showTags: boolean;
  showOrphans: boolean;
  showUnresolved: boolean;
  showArrows: boolean;
  textFadeThreshold: number;
  nodeSize: number;
  linkThickness: number;
  centerForce: number;
  repelForce: number;
  linkForce: number;
  linkDistance: number;
  colorGroups: ColorGroupRule[];
}

const DEFAULT_SETTINGS: GraphSettingsState = {
  localGraph: false,
  localDepth: 1,
  showTags: false,
  showOrphans: true,
  showUnresolved: false,
  showArrows: false,
  textFadeThreshold: 0,
  nodeSize: 1,
  linkThickness: 1,
  centerForce: 0.6,
  repelForce: 6,
  linkForce: 0.8,
  linkDistance: 130,
  colorGroups: [],
};

export function GraphView() {
  const { t } = useTranslation();
  const { state, dispatch, createNote } = useStore();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const nodesRef = useRef<GNode[]>([]);
  const edgesRef = useRef<GEdge[]>([]);
  const dragRef = useRef<string | null>(null);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const wasDragRef = useRef(false);
  const panRef = useRef({ x: 0, y: 0, dragging: false, sx: 0, sy: 0 });
  const targetPanRef = useRef({ x: 0, y: 0 });
  const zoomRef = useRef(1);
  const targetZoomRef = useRef(1);
  const animRef = useRef(0);
  const physicsRef = useRef(true);
  const hoverRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const sizeRef = useRef({ w: 0, h: 0 });

  // Timelapse / entry animation state
  const timelapseRef = useRef<{ active: boolean; startTime: number; duration: number }>({
    active: false,
    startTime: 0,
    duration: 3200,
  });

  const [isPhysicsRunning, setIsPhysicsRunning] = useState(true);
  const [graphStats, setGraphStats] = useState({ nodes: 0, edges: 0 });
  const [showControls, setShowControls] = useState(false);
  const [openSections, setOpenSections] = useState({
    filters: true,
    groups: false,
    display: true,
    forces: false,
  });

  const [filterQuery, setFilterQuery] = useState('');
  const [settings, setSettings] = useState<GraphSettingsState>(() => {
    try {
      const raw = localStorage.getItem(graphSettingsKey(state.activeVaultId));
      if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch {
      // ignore
    }
    return DEFAULT_SETTINGS;
  });

  useEffect(() => {
    try {
      localStorage.setItem(graphSettingsKey(state.activeVaultId), JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [settings, state.activeVaultId]);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const filterQueryRef = useRef(filterQuery);
  filterQueryRef.current = filterQuery;
  const activeNoteIdRef = useRef(state.activeNoteId);
  activeNoteIdRef.current = state.activeNoteId;

  const toggleSection = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Build graph topology from notes, wikilinks, and #tags
  const buildGraph = useCallback(
    (preservePositions = false) => {
      const prevMap = new Map(nodesRef.current.map((n) => [n.id, n]));
      const cx = sizeRef.current.w / 2 || 450;
      const cy = sizeRef.current.h / 2 || 320;

      const noteTitleMap = new Map(state.notes.map((n) => [n.title.toLowerCase(), n]));
      const folderMap = new Map(state.folders.map((f) => [f.id, f.name]));

      const nodeMap = new Map<string, GNode>();
      const adjCount = new Map<string, number>();
      const edgeList: GEdge[] = [];
      const edgeSet = new Set<string>();

      const addEdge = (from: string, to: string) => {
        if (from === to) return;
        const key = `${from}-->${to}`;
        const reverseKey = `${to}-->${from}`;
        if (edgeSet.has(key) || edgeSet.has(reverseKey)) return;
        edgeSet.add(key);
        edgeList.push({ from, to, hoverAlpha: 1 });
        adjCount.set(from, (adjCount.get(from) || 0) + 1);
        adjCount.set(to, (adjCount.get(to) || 0) + 1);
      };

      const deriveGroup = (note: (typeof state.notes)[number]) => {
        if (note.folderId) return folderMap.get(note.folderId) || note.folderId;
        if (note.filePath && note.filePath.includes('/')) {
          return note.filePath.split('/').slice(0, -1).join('/');
        }
        return 'root';
      };

      // 1. Add note nodes
      state.notes.forEach((n, idx) => {
        const tagMatches = Array.from(n.content.matchAll(/(?:^|\s)#([a-zA-Z0-9_/-]+)/g)).map((m) => `#${m[1]}`);
        const prev = preservePositions ? prevMap.get(n.id) : undefined;
        const angle = (idx / Math.max(state.notes.length, 1)) * Math.PI * 2;
        const radius = 40 + Math.sqrt(idx) * 28;
        nodeMap.set(n.id, {
          id: n.id,
          title: n.title,
          kind: 'note',
          x: prev ? prev.x : cx + Math.cos(angle) * radius,
          y: prev ? prev.y : cy + Math.sin(angle) * radius,
          vx: prev ? prev.vx : 0,
          vy: prev ? prev.vy : 0,
          conns: 0,
          group: deriveGroup(n),
          tags: tagMatches,
          createdAt: n.createdAt || idx,
          hoverAlpha: 1,
          hoverScale: 1,
        });
      });

      // 2. Parse [[wikilinks]] and #tags (also match [[note.md]] filenames)
      state.notes.forEach((n) => {
        const matches = n.content.matchAll(/\[\[([^\]|]+?)(?:\|[^\]]+)?\]\]/g);
        for (const m of matches) {
          const targetName = m[1].trim().replace(/\.md$/i, '');
          const targetNote = noteTitleMap.get(targetName.toLowerCase());
          if (targetNote) {
            addEdge(n.id, targetNote.id);
          } else if (settings.showUnresolved) {
            const unresolvedId = `unresolved:${targetName.toLowerCase()}`;
            if (!nodeMap.has(unresolvedId)) {
              const prev = preservePositions ? prevMap.get(unresolvedId) : undefined;
              nodeMap.set(unresolvedId, {
                id: unresolvedId,
                title: targetName,
                kind: 'unresolved',
                x: prev ? prev.x : cx + (Math.random() - 0.5) * 180,
                y: prev ? prev.y : cy + (Math.random() - 0.5) * 180,
                vx: 0,
                vy: 0,
                conns: 0,
                group: 'unresolved',
                tags: [],
                createdAt: n.createdAt || Date.now(),
                hoverAlpha: 1,
                hoverScale: 1,
              });
            }
            addEdge(n.id, unresolvedId);
          }
        }

        if (settings.showTags) {
          const node = nodeMap.get(n.id);
          node?.tags.forEach((tag) => {
            const tagId = `tag:${tag.toLowerCase()}`;
            if (!nodeMap.has(tagId)) {
              const prev = preservePositions ? prevMap.get(tagId) : undefined;
              nodeMap.set(tagId, {
                id: tagId,
                title: tag,
                kind: 'tag',
                x: prev ? prev.x : cx + (Math.random() - 0.5) * 200,
                y: prev ? prev.y : cy + (Math.random() - 0.5) * 200,
                vx: 0,
                vy: 0,
                conns: 0,
                group: 'tag',
                tags: [tag],
                createdAt: n.createdAt || Date.now(),
                hoverAlpha: 1,
                hoverScale: 1,
              });
            }
            addEdge(n.id, tagId);
          });
        }
      });

      // 3. Apply orphan filter, local graph BFS filter, and finalize connection counts
      let finalNodes = Array.from(nodeMap.values()).map((n) => ({
        ...n,
        conns: adjCount.get(n.id) || 0,
      }));

      if (settings.localGraph && state.activeNoteId && nodeMap.has(state.activeNoteId)) {
        const adj = new Map<string, string[]>();
        for (const e of edgeList) {
          if (!adj.has(e.from)) adj.set(e.from, []);
          if (!adj.has(e.to)) adj.set(e.to, []);
          adj.get(e.from)!.push(e.to);
          adj.get(e.to)!.push(e.from);
        }
        const visited = new Set<string>([state.activeNoteId]);
        let frontier = [state.activeNoteId];
        for (let depth = 0; depth < settings.localDepth && frontier.length > 0; depth++) {
          const next: string[] = [];
          for (const id of frontier) {
            for (const neighbor of adj.get(id) || []) {
              if (!visited.has(neighbor)) {
                visited.add(neighbor);
                next.push(neighbor);
              }
            }
          }
          frontier = next;
        }
        finalNodes = finalNodes.filter((n) => visited.has(n.id));
      }

      if (!settings.showOrphans && !(settings.localGraph && state.activeNoteId)) {
        finalNodes = finalNodes.filter((n) => n.conns > 0);
      }

      const visibleIds = new Set(finalNodes.map((n) => n.id));
      const finalEdges = edgeList.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));

      // Sort chronologically for timelapse replay
      finalNodes.sort((a, b) => a.createdAt - b.createdAt);

      nodesRef.current = finalNodes;
      edgesRef.current = finalEdges;
      setGraphStats({ nodes: finalNodes.length, edges: finalEdges.length });
    },
    [
      state.notes,
      state.folders,
      state.activeNoteId,
      settings.localGraph,
      settings.localDepth,
      settings.showTags,
      settings.showOrphans,
      settings.showUnresolved,
    ]
  );

  // Resize canvas with devicePixelRatio for razor-sharp rendering
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const rect = canvas.parentElement!.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      sizeRef.current = { w: rect.width, h: rect.height };
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    buildGraph(nodesRef.current.length > 0);
  }, [buildGraph]);

  // Trigger smooth, unhurried timelapse animation (only on Reload / Animate)
  const startTimelapse = useCallback(() => {
    const cx = sizeRef.current.w / 2 || 450;
    const cy = sizeRef.current.h / 2 || 320;
    physicsRef.current = true;
    setIsPhysicsRunning(true);

    nodesRef.current.forEach((n, idx) => {
      const angle = (idx / Math.max(nodesRef.current.length, 1)) * Math.PI * 2;
      n.x = cx + Math.cos(angle) * 10;
      n.y = cy + Math.sin(angle) * 10;
      n.vx = Math.cos(angle) * 1.1;
      n.vy = Math.sin(angle) * 1.1;
    });

    timelapseRef.current = {
      active: true,
      startTime: performance.now(),
      duration: Math.min(7500, Math.max(3200, nodesRef.current.length * 260)),
    };
  }, []);

  // Main Physics + Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    let running = true;

    const getNodeRadius = (n: GNode, nodeSize: number) => {
      const base = n.kind === 'tag' ? 3.5 : 4.2;
      const degreeBoost = Math.min(6, Math.sqrt(n.conns) * 1.45);
      return (base + degreeBoost) * nodeSize;
    };

    const resolveGroupColor = (n: GNode, rules: ColorGroupRule[]): string | null => {
      for (const rule of rules) {
        if (rule.query.trim() && matchesNodeQuery(n, rule.query)) {
          return rule.color;
        }
      }
      return null;
    };

    function simulate(visibleCount: number) {
      if (!physicsRef.current) return;
      const s = settingsRef.current;
      const nodes = nodesRef.current;
      const activeSlice = Math.min(nodes.length, visibleCount);
      const activeNodes = nodes.slice(0, activeSlice);
      const nodeById = new Map(activeNodes.map((n) => [n.id, n]));
      const edges = edgesRef.current;
      const cx = sizeRef.current.w / 2;
      const cy = sizeRef.current.h / 2;
      const repelStrength = s.repelForce * s.repelForce * 60;
      const linkStiffness = s.linkForce * 0.04;
      const centerPull = s.centerForce * 0.0018;
      const maxRadius = Math.max(180, Math.min(sizeRef.current.w || 800, sizeRef.current.h || 600) * 0.42);

      // 1. Repulsion + soft collision avoidance between nodes
      for (let i = 0; i < activeSlice; i++) {
        const ni = nodes[i];
        const ri = getNodeRadius(ni, s.nodeSize);
        for (let j = i + 1; j < activeSlice; j++) {
          const nj = nodes[j];
          const rj = getNodeRadius(nj, s.nodeSize);
          const dx = nj.x - ni.x;
          const dy = nj.y - ni.y;
          const rawDistSq = dx * dx + dy * dy;
          const distSq = Math.max(rawDistSq, 140);
          const dist = Math.sqrt(distSq);
          let f = repelStrength / distSq;

          const minSep = ri + rj + 10;
          if (dist < minSep) {
            f += (minSep - dist) * 0.12;
          }

          const fx = (dx / dist) * f;
          const fy = (dy / dist) * f;
          ni.vx -= fx;
          ni.vy -= fy;
          nj.vx += fx;
          nj.vy += fy;
        }
      }

      // 2. Elastic spring attraction along edges (responsive when dragging)
      for (const e of edges) {
        const a = nodeById.get(e.from);
        const b = nodeById.get(e.to);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        const f = (dist - s.linkDistance) * linkStiffness;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      // 3. Gentle center gravity + soft circular constellation boundary
      for (let i = 0; i < activeSlice; i++) {
        const n = nodes[i];
        const dx = cx - n.x;
        const dy = cy - n.y;
        n.vx += dx * centerPull;
        n.vy += dy * centerPull;

        const distFromCenter = Math.hypot(dx, dy);
        if (distFromCenter > maxRadius) {
          const excess = (distFromCenter - maxRadius) / distFromCenter;
          n.vx += dx * excess * 0.045;
          n.vy += dy * excess * 0.045;
        }
      }

      // 4. Velocity decay & integration
      for (let i = 0; i < activeSlice; i++) {
        const n = nodes[i];
        if (n.id === dragRef.current) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        n.vx *= 0.72;
        n.vy *= 0.72;
        const speed = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
        if (speed > 18) {
          n.vx = (n.vx / speed) * 18;
          n.vy = (n.vy / speed) * 18;
        }
        n.x += n.vx;
        n.y += n.vy;
      }
    }

    function draw() {
      if (!running) return;

      const s = settingsRef.current;
      const now = performance.now();
      let visibleCount = nodesRef.current.length;

      if (timelapseRef.current.active) {
        const progress = Math.min(1, (now - timelapseRef.current.startTime) / timelapseRef.current.duration);
        visibleCount = Math.max(1, Math.ceil(progress * nodesRef.current.length));
        if (progress >= 1) timelapseRef.current.active = false;
      }

      simulate(visibleCount);

      // Smooth camera interpolation for fluid wheel zoom
      if (!panRef.current.dragging) {
        zoomRef.current += (targetZoomRef.current - zoomRef.current) * 0.25;
        panRef.current.x += (targetPanRef.current.x - panRef.current.x) * 0.25;
        panRef.current.y += (targetPanRef.current.y - panRef.current.y) * 0.25;
      }

      const dpr = window.devicePixelRatio || 1;
      const w = sizeRef.current.w;
      const h = sizeRef.current.h;
      const z = zoomRef.current;
      const p = panRef.current;
      const nodes = nodesRef.current.slice(0, visibleCount);
      const visibleIdSet = new Set(nodes.map((n) => n.id));
      const nodeById = new Map(nodes.map((n) => [n.id, n]));
      const edges = edgesRef.current.filter((e) => visibleIdSet.has(e.from) && visibleIdSet.has(e.to));

      const css = getComputedStyle(document.body);
      const bgBase = css.getPropertyValue('--bg-base').trim() || '#16181d';
      const textCol = css.getPropertyValue('--text').trim() || '#dadada';
      const textMuted = css.getPropertyValue('--text-muted').trim() || '#888888';
      const accentCol = css.getPropertyValue('--accent').trim() || '#7c3aed';
      const accentHover = css.getPropertyValue('--accent-hover').trim() || accentCol;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Flat clean background matching theme
      ctx.fillStyle = bgBase;
      ctx.fillRect(0, 0, w, h);

      const queryTrimmed = filterQueryRef.current.trim();
      const matchesFilter = (n: GNode) => !queryTrimmed || matchesNodeQuery(n, queryTrimmed);

      // Focus node = hovered node, or active note if nothing hovered
      const focusId = hoverRef.current;
      const focusNeighbors = new Set<string>();
      if (focusId) {
        for (const e of edges) {
          if (e.from === focusId) focusNeighbors.add(e.to);
          if (e.to === focusId) focusNeighbors.add(e.from);
        }
      }

      ctx.translate(p.x, p.y);
      ctx.scale(z, z);

      // 1. Draw Edges with smooth hover dimming
      for (const e of edges) {
        const a = nodeById.get(e.from);
        const b = nodeById.get(e.to);
        if (!a || !b) continue;

        const isFocusedEdge = focusId !== null && (e.from === focusId || e.to === focusId);
        const targetAlpha = focusId
          ? isFocusedEdge
            ? 0.92
            : 0.07
          : queryTrimmed && !matchesFilter(a) && !matchesFilter(b)
          ? 0.1
          : 0.55;

        e.hoverAlpha += (targetAlpha - e.hoverAlpha) * 0.18;

        ctx.save();
        ctx.globalAlpha = e.hoverAlpha;
        ctx.strokeStyle = isFocusedEdge ? accentCol : 'rgba(170, 180, 196, 0.45)';
        ctx.lineWidth = (isFocusedEdge ? 1.5 : 0.85) * s.linkThickness / Math.max(0.55, Math.sqrt(z));
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        // Directional Arrowhead when enabled
        if (s.showArrows) {
          const rB = getNodeRadius(b, s.nodeSize);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          if (dist > rB + 8) {
            const angle = Math.atan2(dy, dx);
            const tipX = b.x - (dx / dist) * (rB + 2);
            const tipY = b.y - (dy / dist) * (rB + 2);
            const arrowLen = 6 * Math.max(0.7, Math.min(1.4, s.linkThickness));
            ctx.fillStyle = isFocusedEdge ? accentCol : textMuted;
            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(tipX - arrowLen * Math.cos(angle - Math.PI / 6), tipY - arrowLen * Math.sin(angle - Math.PI / 6));
            ctx.lineTo(tipX - arrowLen * Math.cos(angle + Math.PI / 6), tipY - arrowLen * Math.sin(angle + Math.PI / 6));
            ctx.closePath();
            ctx.fill();
          }
        }
        ctx.restore();
      }

      // 2. Draw Nodes with smooth hover dimming & zoom-based text fade
      // Text fade threshold: zoom level where labels start appearing
      const fadeThresholdZoom = Math.pow(2, -s.textFadeThreshold) * 0.75;
      const baseLabelAlpha = Math.max(0, Math.min(1, (z - fadeThresholdZoom * 0.6) / (fadeThresholdZoom * 0.6)));

      for (const n of nodes) {
        const r = getNodeRadius(n, s.nodeSize);
        const isHovered = n.id === hoverRef.current;
        const isActiveNote = n.id === activeNoteIdRef.current;
        const isFocusNeighbor = focusNeighbors.has(n.id);
        const isDimmedBySearch = queryTrimmed !== '' && !matchesFilter(n);

        const targetAlpha = focusId
          ? isHovered || isFocusNeighbor
            ? 1
            : 0.14
          : isDimmedBySearch
          ? 0.18
          : 1;

        const targetScale = isHovered ? 1.32 : isFocusNeighbor ? 1.12 : 1;
        n.hoverAlpha += (targetAlpha - n.hoverAlpha) * 0.2;
        n.hoverScale += (targetScale - n.hoverScale) * 0.22;

        const drawR = r * n.hoverScale;
        const customColor = resolveGroupColor(n, s.colorGroups);
        let fill = textMuted;
        if (isHovered) {
          fill = accentCol;
        } else if (isFocusNeighbor) {
          fill = accentHover;
        } else if (customColor) {
          fill = customColor;
        } else if (n.kind === 'tag') {
          fill = '#44cf6e';
        } else if (n.kind === 'unresolved') {
          fill = textMuted;
        } else {
          fill = '#d0d6e0';
        }

        ctx.save();
        ctx.globalAlpha = n.kind === 'unresolved' ? n.hoverAlpha * 0.45 : n.hoverAlpha;

        // Subtle focus ring on hovered node or active note
        if (isHovered || (!focusId && isActiveNote)) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, drawR + 2.5 / Math.max(0.6, z), 0, Math.PI * 2);
          ctx.strokeStyle = accentCol;
          ctx.lineWidth = 1.5 / Math.max(0.6, z);
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(n.x, n.y, drawR, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.restore();

        // Label rendering (smooth fade on zoom, always crisp on hover/neighbor)
        const labelAlpha = isHovered || isFocusNeighbor
          ? 1
          : Math.min(n.hoverAlpha, baseLabelAlpha);

        if (labelAlpha > 0.03) {
          ctx.save();
          ctx.globalAlpha = labelAlpha;
          ctx.fillStyle = isHovered || isFocusNeighbor ? textCol : textMuted;
          const fontSize = Math.max(9, Math.min(13, 11 / Math.max(0.75, Math.sqrt(z))));
          ctx.font = `${isHovered ? '600 ' : ''}${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(n.title, n.x, n.y + r + fontSize + 4);
          ctx.restore();
        }
      }

      ctx.restore();
      animRef.current = requestAnimationFrame(draw);
    }

    animRef.current = requestAnimationFrame(draw);
    return () => {
      running = false;
      cancelAnimationFrame(animRef.current);
    };
  }, []);

  const getNodeAt = useCallback((mx: number, my: number) => {
    const z = zoomRef.current;
    const p = panRef.current;
    const wx = (mx - p.x) / z;
    const wy = (my - p.y) / z;
    const nodeSize = settingsRef.current.nodeSize;
    for (const n of [...nodesRef.current].reverse()) {
      const base = n.kind === 'tag' ? 3.5 : 4.2;
      const r = (base + Math.min(6, Math.sqrt(n.conns) * 1.45)) * nodeSize + 8 / z;
      if ((wx - n.x) ** 2 + (wy - n.y) ** 2 <= r * r) return n;
    }
    return null;
  }, []);

  const handleDown = (e: React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const n = getNodeAt(e.clientX - rect.left, e.clientY - rect.top);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    wasDragRef.current = false;
    if (n) {
      dragRef.current = n.id;
      n.vx = 0;
      n.vy = 0;
    } else {
      panRef.current.dragging = true;
      panRef.current.sx = e.clientX - panRef.current.x;
      panRef.current.sy = e.clientY - panRef.current.y;
    }
  };

  const handleMove = (e: React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (dragRef.current) {
      if (Math.hypot(e.clientX - dragStartRef.current.x, e.clientY - dragStartRef.current.y) > 6) {
        wasDragRef.current = true;
      }
      if (!wasDragRef.current) return;
      const z = zoomRef.current;
      const p = panRef.current;
      const n = nodesRef.current.find((nd) => nd.id === dragRef.current);
      if (n) {
        n.x = (mx - p.x) / z;
        n.y = (my - p.y) / z;
        n.vx = 0;
        n.vy = 0;
      }
    } else if (panRef.current.dragging) {
      const nextX = e.clientX - panRef.current.sx;
      const nextY = e.clientY - panRef.current.sy;
      panRef.current.x = nextX;
      panRef.current.y = nextY;
      targetPanRef.current.x = nextX;
      targetPanRef.current.y = nextY;
    } else {
      const n = getNodeAt(mx, my);
      hoverRef.current = n ? n.id : null;
      if (canvasRef.current) {
        canvasRef.current.style.cursor = n ? 'pointer' : 'grab';
      }
    }
  };

  const handleUp = () => {
    const clickedId = dragRef.current;
    if (clickedId) {
      const n = nodesRef.current.find((nd) => nd.id === clickedId);
      if (n) {
        n.vx = 0;
        n.vy = 0;
        if (!wasDragRef.current) {
          selectedRef.current = n.id;
          if (n.kind === 'note') {
            // OPEN_TAB automatically sets showGraphView: false and activates the note on the home screen
            dispatch({ type: 'OPEN_TAB', payload: n.id });
          } else if (n.kind === 'unresolved') {
            createNote(n.title);
          } else if (n.kind === 'tag') {
            setFilterQuery(n.title);
          }
        }
      }
    } else if (!panRef.current.dragging) {
      selectedRef.current = null;
    }
    dragRef.current = null;
    wasDragRef.current = false;
    panRef.current.dragging = false;
  };

  // Cursor-centered smooth wheel zoom (non-passive listener avoids browser warning)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      const oldZoom = targetZoomRef.current;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const nextZoom = Math.max(0.12, Math.min(6, oldZoom * factor));

      const worldX = (mx - targetPanRef.current.x) / oldZoom;
      const worldY = (my - targetPanRef.current.y) / oldZoom;

      targetZoomRef.current = nextZoom;
      targetPanRef.current.x = mx - worldX * nextZoom;
      targetPanRef.current.y = my - worldY * nextZoom;
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // Escape closes controls drawer first, then closes graph view
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showControls) {
        setShowControls(false);
      } else {
        dispatch({ type: 'TOGGLE_GRAPH_VIEW' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showControls, dispatch]);

  const zoomAtCenter = (factor: number) => {
    const cx = sizeRef.current.w / 2;
    const cy = sizeRef.current.h / 2;
    const oldZoom = targetZoomRef.current;
    const nextZoom = Math.max(0.12, Math.min(6, oldZoom * factor));
    const worldX = (cx - targetPanRef.current.x) / oldZoom;
    const worldY = (cy - targetPanRef.current.y) / oldZoom;
    targetZoomRef.current = nextZoom;
    targetPanRef.current.x = cx - worldX * nextZoom;
    targetPanRef.current.y = cy - worldY * nextZoom;
  };

  const fitToView = () => {
    const nodes = nodesRef.current;
    const w = sizeRef.current.w;
    const h = sizeRef.current.h;
    if (!nodes.length || !w || !h) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const gw = Math.max(60, maxX - minX);
    const gh = Math.max(60, maxY - minY);
    const nextZoom = Math.max(0.2, Math.min(2.5, Math.min((w * 0.78) / gw, (h * 0.78) / gh)));
    const gcx = (minX + maxX) / 2;
    const gcy = (minY + maxY) / 2;
    targetZoomRef.current = nextZoom;
    targetPanRef.current.x = w / 2 - gcx * nextZoom;
    targetPanRef.current.y = h / 2 - gcy * nextZoom;
  };

  const resetView = () => {
    targetZoomRef.current = 1;
    targetPanRef.current = { x: 0, y: 0 };
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0, dragging: false, sx: 0, sy: 0 };
    buildGraph(false);
    startTimelapse();
  };

  const togglePhysics = () => {
    physicsRef.current = !physicsRef.current;
    setIsPhysicsRunning(physicsRef.current);
  };

  const exportGraphPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, 'flint-graph.png');
    }, 'image/png');
  };

  const exportGraphSvg = () => {
    const nodes = nodesRef.current;
    if (!nodes.length) return;
    const css = getComputedStyle(document.body);
    const bgBase = css.getPropertyValue('--bg-base').trim() || '#1e1e1e';
    const textCol = css.getPropertyValue('--text-muted').trim() || '#808080';
    const pad = 60;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const vbX = minX - pad;
    const vbY = minY - pad;
    const vbW = Math.max(200, maxX - minX + pad * 2);
    const vbH = Math.max(200, maxY - minY + pad * 2);
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const lines = edgesRef.current.map((e) => {
      const a = nodeMap.get(e.from);
      const b = nodeMap.get(e.to);
      if (!a || !b) return '';
      return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="rgba(170,180,196,0.45)" stroke-width="${(0.9 * settings.linkThickness).toFixed(2)}" />`;
    }).join('');

    const circles = nodes.map((n) => {
      const r = (n.kind === 'tag' ? 3.5 : 4.2 + Math.min(6, Math.sqrt(n.conns) * 1.45)) * settings.nodeSize;
      const fill = n.kind === 'tag' ? '#44cf6e' : n.kind === 'unresolved' ? textCol : '#d0d6e0';
      return `<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}" />` +
        `<text x="${n.x.toFixed(1)}" y="${(n.y + r + 14).toFixed(1)}" fill="${textCol}" font-size="11" font-family="sans-serif" text-anchor="middle">${esc(n.title)}</text>`;
    }).join('');

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" width="${Math.round(vbW)}" height="${Math.round(vbH)}"><rect x="${vbX.toFixed(1)}" y="${vbY.toFixed(1)}" width="${vbW.toFixed(1)}" height="${vbH.toFixed(1)}" fill="${bgBase}" />${lines}${circles}</svg>`;
    downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), 'flint-graph.svg');
  };

  const addColorGroup = () => {
    const nextColor = DEFAULT_GROUP_COLORS[settings.colorGroups.length % DEFAULT_GROUP_COLORS.length];
    setSettings((prev) => ({
      ...prev,
      colorGroups: [
        ...prev.colorGroups,
        { id: `grp-${Date.now()}`, query: '', color: nextColor },
      ],
    }));
  };

  const sliderStyle = { width: '100%', accentColor: 'var(--accent)', margin: 0, cursor: 'pointer' };

  return (
    <div className="fixed inset-0 animate-fade-in" style={{ zIndex: 100, background: 'var(--bg-base)' }}>
      <canvas
        ref={canvasRef}
        onMouseDown={handleDown}
        onMouseMove={handleMove}
        onMouseUp={handleUp}
        onMouseLeave={handleUp}
        style={{ display: 'block', width: '100%', height: '100%' }}
      />

      {/* Top-Left Global / Local Graph Switcher */}
      {state.activeNoteId && (
        <div
          style={{
            position: 'absolute',
            top: 14,
            left: 14,
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            padding: 3,
            zIndex: 20,
            boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
          }}
        >
          <button
            onClick={() => setSettings((s) => ({ ...s, localGraph: false }))}
            style={{
              padding: '4px 10px',
              borderRadius: 4,
              border: 'none',
              background: !settings.localGraph ? 'var(--bg-elevated)' : 'transparent',
              color: !settings.localGraph ? 'var(--text)' : 'var(--text-muted)',
              fontSize: 11,
              fontWeight: !settings.localGraph ? 600 : 500,
              cursor: 'pointer',
            }}
          >
            {t('graph.global', 'Global')}
          </button>
          <button
            onClick={() => setSettings((s) => ({ ...s, localGraph: true }))}
            style={{
              padding: '4px 10px',
              borderRadius: 4,
              border: 'none',
              background: settings.localGraph ? 'var(--bg-elevated)' : 'transparent',
              color: settings.localGraph ? 'var(--text)' : 'var(--text-muted)',
              fontSize: 11,
              fontWeight: settings.localGraph ? 600 : 500,
              cursor: 'pointer',
            }}
          >
            {t('graph.local', 'Local')}
          </button>
        </div>
      )}

      {/* Top-Right Close + Settings Controls */}
      <div
        style={{
          position: 'absolute',
          top: 14,
          right: 14,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: 8,
          zIndex: 20,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            onClick={() => setShowControls((v) => !v)}
            title={t('graph.settings')}
            style={{
              width: 32,
              height: 32,
              borderRadius: 6,
              background: showControls ? 'var(--bg-elevated)' : 'var(--bg-surface)',
              border: '1px solid var(--border)',
              color: showControls ? 'var(--accent)' : 'var(--text-secondary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
            }}
          >
            <Settings size={15} />
          </button>

          <button
            onClick={() => dispatch({ type: 'TOGGLE_GRAPH_VIEW' })}
            title="Close Graph (Esc)"
            style={{
              width: 32,
              height: 32,
              borderRadius: 6,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border)',
              color: 'var(--text-secondary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Collapsible Graph Controls Drawer */}
        {showControls && (
          <div
            style={{
              width: 280,
              maxHeight: 'calc(100vh - 80px)',
              overflowY: 'auto',
              background: 'color-mix(in srgb, var(--bg-surface) 90%, transparent)',
              backdropFilter: 'blur(12px)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              boxShadow: '0 10px 30px rgba(0,0,0,0.35)',
              color: 'var(--text)',
              fontSize: 12,
            }}
          >
            {/* Drawer Header */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 12px',
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                {t('graph.settings')}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <button
                  onClick={() => setSettings(DEFAULT_SETTINGS)}
                  title={t('graph.restoreDefaults', 'Restore default settings')}
                  style={{ ...miniBtnStyle, width: 24, height: 24 }}
                >
                  <RotateCcw size={13} />
                </button>
                <button
                  onClick={() => setShowControls(false)}
                  title={t('common.close', 'Close')}
                  style={{ ...miniBtnStyle, width: 24, height: 24 }}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
            {/* Section 1: Filters */}
            <SectionHeader
              title={t('graph.filters', 'Filters')}
              open={openSections.filters}
              onToggle={() => toggleSection('filters')}
            />
            {openSections.filters && (
              <div style={{ padding: '4px 14px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    background: 'var(--bg-deep)',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '5px 8px',
                  }}
                >
                  <Search size={13} style={{ color: 'var(--text-dim)', flexShrink: 0 }} />
                  <input
                    type="text"
                    placeholder={t('graph.filterPlaceholder')}
                    value={filterQuery}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--text)',
                      fontSize: 12,
                      outline: 'none',
                      width: '100%',
                    }}
                  />
                  {filterQuery && (
                    <button
                      onClick={() => setFilterQuery('')}
                      style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', padding: 0 }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {settings.localGraph && state.activeNoteId && (
                  <SliderRow
                    label={t('graph.depth')}
                    value={`${settings.localDepth}`}
                    min={1}
                    max={3}
                    step={1}
                    numValue={settings.localDepth}
                    onChange={(v) => setSettings((s) => ({ ...s, localDepth: v }))}
                    style={sliderStyle}
                  />
                )}

                <ToggleRow
                  label={t('graph.tags', 'Tags')}
                  checked={settings.showTags}
                  onChange={(v) => setSettings((s) => ({ ...s, showTags: v }))}
                />
                <ToggleRow
                  label={t('graph.orphans', 'Orphans')}
                  checked={settings.showOrphans}
                  onChange={(v) => setSettings((s) => ({ ...s, showOrphans: v }))}
                />
                <ToggleRow
                  label={t('graph.existingOnly', 'Existing files only')}
                  checked={!settings.showUnresolved}
                  onChange={(v) => setSettings((s) => ({ ...s, showUnresolved: !v }))}
                />
              </div>
            )}

            {/* Section 2: Groups */}
            <SectionHeader
              title={t('graph.groups', 'Groups')}
              open={openSections.groups}
              onToggle={() => toggleSection('groups')}
            />
            {openSections.groups && (
              <div style={{ padding: '4px 14px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {settings.colorGroups.map((grp) => (
                  <div key={grp.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="text"
                      placeholder="folder, #tag, or text..."
                      value={grp.query}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          colorGroups: s.colorGroups.map((g) =>
                            g.id === grp.id ? { ...g, query: e.target.value } : g
                          ),
                        }))
                      }
                      style={{
                        flex: 1,
                        background: 'var(--bg-deep)',
                        border: '1px solid var(--border)',
                        borderRadius: 5,
                        padding: '4px 8px',
                        color: 'var(--text)',
                        fontSize: 11,
                        outline: 'none',
                      }}
                    />
                    <label
                      title="Pick group color"
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: grp.color,
                        border: '1px solid var(--border)',
                        cursor: 'pointer',
                        flexShrink: 0,
                        position: 'relative',
                        overflow: 'hidden',
                      }}
                    >
                      <input
                        type="color"
                        value={grp.color}
                        onChange={(e) =>
                          setSettings((s) => ({
                            ...s,
                            colorGroups: s.colorGroups.map((g) =>
                              g.id === grp.id ? { ...g, color: e.target.value } : g
                            ),
                          }))
                        }
                        style={{
                          position: 'absolute',
                          inset: 0,
                          opacity: 0,
                          cursor: 'pointer',
                          width: '100%',
                          height: '100%',
                        }}
                      />
                    </label>
                    <button
                      onClick={() =>
                        setSettings((s) => ({
                          ...s,
                          colorGroups: s.colorGroups.filter((g) => g.id !== grp.id),
                        }))
                      }
                      style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', padding: 2 }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
                <button
                  onClick={addColorGroup}
                  style={{
                    width: '100%',
                    padding: '5px 0',
                    background: 'var(--accent)',
                    border: 'none',
                    borderRadius: 5,
                    color: '#fff',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                  }}
                >
                  <Plus size={12} /> {t('graph.newGroup', 'New group')}
                </button>
              </div>
            )}

            {/* Section 3: Display */}
            <SectionHeader
              title={t('graph.display', 'Display')}
              open={openSections.display}
              onToggle={() => toggleSection('display')}
            />
            {openSections.display && (
              <div style={{ padding: '4px 14px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <ToggleRow
                  label={t('graph.arrows', 'Arrows')}
                  checked={settings.showArrows}
                  onChange={(v) => setSettings((s) => ({ ...s, showArrows: v }))}
                />
                <SliderRow
                  label={t('graph.textFadeThreshold', 'Text fade threshold')}
                  value={settings.textFadeThreshold.toFixed(1)}
                  min={-3}
                  max={3}
                  step={0.1}
                  numValue={settings.textFadeThreshold}
                  onChange={(v) => setSettings((s) => ({ ...s, textFadeThreshold: v }))}
                  style={sliderStyle}
                />
                <SliderRow
                  label={t('graph.nodeSize', 'Node size')}
                  value={settings.nodeSize.toFixed(1)}
                  min={0.3}
                  max={3}
                  step={0.1}
                  numValue={settings.nodeSize}
                  onChange={(v) => setSettings((s) => ({ ...s, nodeSize: v }))}
                  style={sliderStyle}
                />
                <SliderRow
                  label={t('graph.linkThickness', 'Link thickness')}
                  value={settings.linkThickness.toFixed(1)}
                  min={0.2}
                  max={3}
                  step={0.1}
                  numValue={settings.linkThickness}
                  onChange={(v) => setSettings((s) => ({ ...s, linkThickness: v }))}
                  style={sliderStyle}
                />
                <button
                  onClick={startTimelapse}
                  style={{
                    width: '100%',
                    padding: '6px 0',
                    background: 'var(--bg-deep)',
                    border: '1px solid var(--border)',
                    borderRadius: 5,
                    color: 'var(--text)',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <Sparkles size={12} color="var(--accent)" /> {t('graph.animate', 'Animate')}
                </button>
              </div>
            )}

            {/* Section 4: Forces */}
            <SectionHeader
              title={t('graph.forces', 'Forces')}
              open={openSections.forces}
              onToggle={() => toggleSection('forces')}
            />
            {openSections.forces && (
              <div style={{ padding: '4px 14px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <SliderRow
                  label={t('graph.centerForce', 'Center force')}
                  value={settings.centerForce.toFixed(2)}
                  min={0}
                  max={1}
                  step={0.05}
                  numValue={settings.centerForce}
                  onChange={(v) => setSettings((s) => ({ ...s, centerForce: v }))}
                  style={sliderStyle}
                />
                <SliderRow
                  label={t('graph.repelForce', 'Repel force')}
                  value={settings.repelForce.toFixed(1)}
                  min={1}
                  max={20}
                  step={0.5}
                  numValue={settings.repelForce}
                  onChange={(v) => setSettings((s) => ({ ...s, repelForce: v }))}
                  style={sliderStyle}
                />
                <SliderRow
                  label={t('graph.linkForce', 'Link force')}
                  value={settings.linkForce.toFixed(2)}
                  min={0}
                  max={1}
                  step={0.05}
                  numValue={settings.linkForce}
                  onChange={(v) => setSettings((s) => ({ ...s, linkForce: v }))}
                  style={sliderStyle}
                />
                <SliderRow
                  label={t('graph.linkDistance')}
                  value={`${settings.linkDistance}`}
                  min={50}
                  max={500}
                  step={10}
                  numValue={settings.linkDistance}
                  onChange={(v) => setSettings((s) => ({ ...s, linkDistance: v }))}
                  style={sliderStyle}
                />
                <button
                  onClick={() => setSettings(DEFAULT_SETTINGS)}
                  style={{
                    width: '100%',
                    padding: '5px 0',
                    background: 'none',
                    border: '1px solid var(--border)',
                    borderRadius: 5,
                    color: 'var(--text-muted)',
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  {t('graph.restoreDefaults', 'Restore default settings')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom-Left Subtle Stats & Zoom Pill */}
      <div
        style={{
          position: 'absolute',
          bottom: 14,
          left: 14,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 6,
          padding: '4px 10px',
          fontSize: 11,
          color: 'var(--text-muted)',
          zIndex: 20,
        }}
      >
        <span>{t('graph.nodesAndLinks', { nodes: graphStats.nodes, edges: graphStats.edges })}</span>
      </div>

      {/* Bottom-Right Zoom & Physics Pill */}
      <div
        style={{
          position: 'absolute',
          bottom: 14,
          right: 14,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 6,
          padding: 3,
          zIndex: 20,
        }}
      >
        <button onClick={() => zoomAtCenter(1.2)} title={t('graph.zoomIn')} style={miniBtnStyle}>
          <ZoomIn size={14} />
        </button>
        <button onClick={() => zoomAtCenter(0.83)} title={t('graph.zoomOut')} style={miniBtnStyle}>
          <ZoomOut size={14} />
        </button>
        <button onClick={fitToView} title={t('graph.fit', 'Fit to view')} style={miniBtnStyle}>
          <Maximize2 size={14} />
        </button>
        <button onClick={resetView} title={t('graph.reset')} style={miniBtnStyle}>
          <RotateCcw size={14} />
        </button>
        <button
          onClick={togglePhysics}
          title={isPhysicsRunning ? t('graph.pausePhysics') : t('graph.resumePhysics')}
          style={{ ...miniBtnStyle, color: isPhysicsRunning ? 'var(--text-secondary)' : 'var(--accent)' }}
        >
          {isPhysicsRunning ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <div style={{ width: 1, height: 16, background: 'var(--border)', margin: '0 2px' }} />
        <button onClick={exportGraphPng} title="Export PNG" style={miniBtnStyle}>
          <ImageDown size={14} />
        </button>
        <button onClick={exportGraphSvg} title="Export SVG" style={miniBtnStyle}>
          <FileCode2 size={14} />
        </button>
      </div>
    </div>
  );
}

function SectionHeader({ title, open, onToggle }: { title: string; open: boolean; onToggle: () => void }) {
  return (
    <button
      onClick={onToggle}
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '10px 12px',
        background: 'none',
        border: 'none',
        borderTop: '1px solid var(--border)',
        color: 'var(--text)',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      <span>{title}</span>
    </button>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (val: boolean) => void }) {
  return (
    <div
      onClick={() => onChange(!checked)}
      role="switch"
      aria-checked={checked}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        cursor: 'pointer',
        color: 'var(--text-secondary)',
        fontSize: 12,
        userSelect: 'none',
      }}
    >
      <span>{label}</span>
      <div
        style={{
          width: 32,
          height: 18,
          borderRadius: 999,
          background: checked ? 'var(--accent)' : 'var(--border)',
          position: 'relative',
          transition: 'background 0.16s ease',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: 14,
            height: 14,
            borderRadius: '50%',
            background: '#ffffff',
            position: 'absolute',
            top: 2,
            left: checked ? 16 : 2,
            transition: 'left 0.16s ease',
            boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
          }}
        />
      </div>
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  numValue,
  onChange,
  style,
}: {
  label: string;
  value: string;
  min: number;
  max: number;
  step: number;
  numValue: number;
  onChange: (val: number) => void;
  style: React.CSSProperties;
}) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: 11, marginBottom: 3 }}>
        <span>{label}</span>
        <span style={{ color: 'var(--text-muted)' }}>{value}</span>
      </div>
      <input
        type="range"
        className="graph-range"
        min={min}
        max={max}
        step={step}
        value={numValue}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={style}
      />
    </div>
  );
}

const miniBtnStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  background: 'none',
  border: 'none',
  color: 'var(--text-secondary)',
  cursor: 'pointer',
  borderRadius: 4,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};
