import { useCallback, useEffect, useRef, useState } from 'react';
import './Board.css';
import './Board.theme.css';
import Illustration, { AvatarStack, FeatureVisual } from './Illustration';
import LandingCanvas from './components/LandingCanvas';
import {
  drawDiagram,
  fitDiagramToViewport,
} from './diagramRenderer';

const API_URL = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const WS_URL = (import.meta.env.VITE_WS_URL || API_URL.replace(/^http/, 'ws')).replace(/\/+$/, '');
const PARTICIPANT_COLOR = '#6366f1';

const NODE_WIDTH = 180;
const NODE_HEIGHT = 70;

const cloneDiagram = (diagram) => (
  diagram ? JSON.parse(JSON.stringify(diagram)) : null
);

const createHistoryId = () => (
  globalThis.crypto?.randomUUID?.() ||
  `diagram-${Date.now()}-${Math.random().toString(36).slice(2)}`
);

const valuesEqual = (left, right) => (
  JSON.stringify(left) === JSON.stringify(right)
);

// Apply only the properties changed by one local action. If a collaborator
// changed the same property afterwards, keep their newer value.
const applyDiagramTransition = (currentDiagram, fromDiagram, toDiagram, mode = 'normal') => {
  if (valuesEqual(currentDiagram, fromDiagram)) {
    return cloneDiagram(toDiagram);
  }

  if (mode === 'undo-create' && currentDiagram && fromDiagram) {
    const sourceNodes = new Map(fromDiagram.nodes.map((item) => [item.id, item]));
    const sourceEdges = new Map(fromDiagram.edges.map((item) => [item.id, item]));
    const nodes = currentDiagram.nodes.filter((item) =>
      !sourceNodes.has(item.id) || !valuesEqual(item, sourceNodes.get(item.id))
    );
    const nodeIds = new Set(nodes.map((item) => item.id));
    const edges = currentDiagram.edges.filter((item) =>
      (!sourceEdges.has(item.id) || !valuesEqual(item, sourceEdges.get(item.id))) &&
      nodeIds.has(item.source) && nodeIds.has(item.target)
    );
    return nodes.length ? { ...currentDiagram, nodes, edges } : null;
  }

  if (mode === 'redo-create' && toDiagram) {
    if (!currentDiagram) return cloneDiagram(toDiagram);
    const nodes = [...currentDiagram.nodes];
    const nodeIds = new Set(nodes.map((item) => item.id));
    toDiagram.nodes.forEach((item) => {
      if (!nodeIds.has(item.id)) nodes.push({ ...item });
    });
    const edges = [...currentDiagram.edges];
    const edgeIds = new Set(edges.map((item) => item.id));
    toDiagram.edges.forEach((item) => {
      if (!edgeIds.has(item.id) && nodes.some((node) => node.id === item.source) &&
          nodes.some((node) => node.id === item.target)) edges.push({ ...item });
    });
    return { ...currentDiagram, nodes, edges };
  }

  if (!currentDiagram) {
    return fromDiagram === null ? cloneDiagram(toDiagram) : null;
  }

  // Clear is reversible only if nobody has changed the board since it happened.
  if (!fromDiagram || !toDiagram) return currentDiagram;

  const result = cloneDiagram(currentDiagram);
  for (const key of ['title', 'diagram_type']) {
    if (!valuesEqual(fromDiagram[key], toDiagram[key]) &&
        valuesEqual(result[key], fromDiagram[key])) {
      result[key] = toDiagram[key];
    }
  }

  const mergeItems = (currentItems, fromItems, toItems) => {
    const current = new Map(currentItems.map((item) => [item.id, { ...item }]));
    const from = new Map(fromItems.map((item) => [item.id, item]));
    const to = new Map(toItems.map((item) => [item.id, item]));

    for (const id of new Set([...from.keys(), ...to.keys()])) {
      const before = from.get(id);
      const after = to.get(id);
      const now = current.get(id);

      if (!before && after) {
        if (!now) current.set(id, { ...after });
        continue;
      }
      if (before && !after) {
        if (now && valuesEqual(now, before)) current.delete(id);
        continue;
      }
      if (!before || !after || !now) continue;

      const merged = { ...now };
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (!valuesEqual(before[key], after[key]) && valuesEqual(now[key], before[key])) {
          if (Object.prototype.hasOwnProperty.call(after, key)) merged[key] = after[key];
          else delete merged[key];
        }
      }
      current.set(id, merged);
    }
    return Array.from(current.values());
  };

  result.nodes = mergeItems(currentDiagram.nodes, fromDiagram.nodes, toDiagram.nodes);
  result.edges = mergeItems(currentDiagram.edges, fromDiagram.edges, toDiagram.edges);
  const validNodeIds = new Set(result.nodes.map((node) => node.id));
  result.edges = result.edges.filter((edge) =>
    validNodeIds.has(edge.source) && validNodeIds.has(edge.target)
  );
  return result.nodes.length ? result : null;
};

const NODE_TYPES = [
  { value: 'start', label: 'Start' },
  { value: 'end', label: 'End' },
  { value: 'process', label: 'Process' },
  { value: 'decision', label: 'Decision' },
  { value: 'input', label: 'Input' },
  { value: 'output', label: 'Output' },
];

/* ==========================================
   UI-ONLY HELPERS (no logic)
========================================== */

const ICON_PATHS = {
  select: 'M4.04 4.69a.5.5 0 0 1 .65-.65l16 6.5a.5.5 0 0 1-.06.95l-6.12 1.58a2 2 0 0 0-1.44 1.43l-1.58 6.13a.5.5 0 0 1-.95.06z',
  hand: 'M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-6-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15',
  pen: 'M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z',
  eraser: 'm7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21M22 21H7M5 11l9 9',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  trash: 'M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'm15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  fit: 'M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  menu: 'M4 6h16M4 12h16M4 18h16',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  sparkles: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16v4M17 18h4',
  code: 'm16 18 6-6-6-6M8 6l-6 6 6 6',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  close: 'M18 6 6 18M6 6l12 12',
  keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  back: 'm15 18-6-6 6-6',
  share: 'M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13',
  image: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM21 15l-5-5L5 21',
  json: 'M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 21h1a2 2 0 0 0 2-2v-5a2 2 0 0 1 2-2 2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1',
  send: 'm22 2-7 20-4-9-9-4zM22 2 11 13',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  flask: 'M10 2v7.5L4.5 19a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9.5V2M8.5 2h7',
  rectangle: 'M3 5h18v14H3z',
  ellipse: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z',
  diamond: 'M12 2l10 10-10 10L2 12z',
  line: 'M5 19 19 5',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  text: 'M4 7V4h16v3M9 20h6M12 4v16',
  grid: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  record: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v.01',
  play: 'm8 5 12 7-12 7z',
  stop: 'M6 6h12v12H6z',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01',
};

function Icon({ name }) {
  return (
    <svg
      className="bd-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

const AI_EXAMPLES = [
  'Login flowchart with error handling',
  'Smart hospital management architecture',
  'Online food delivery process',

];

const FUTURE_TOOLS = [
  { id: 'rectangle', label: 'Rectangle' },
  { id: 'ellipse', label: 'Circle / ellipse' },
  { id: 'diamond', label: 'Diamond' },
  { id: 'line', label: 'Line' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'text', label: 'Text' },
  { id: 'image', label: 'Insert image' },
];

function BoardScreen({
  roomId,
  onBack,
  user,
  onLogout,
  boardTitle = 'Untitled board',
  roomRole = 'owner',
  onTitleSaved,
}) {
 useEffect(() => {
  console.log("BOARD SCREEN MOUNTED");

  return () => {
    console.log("BOARD SCREEN UNMOUNTED");
  };
}, []);
  const canvasRef = useRef(null);
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const reconnectAttemptsRef = useRef(0);
  const lastPointRef = useRef(null);
  const drawingRef = useRef(false);
  const activeStrokeIdRef = useRef(null);
  const freehandUndoStackRef = useRef([]);
  const freehandRedoStackRef = useRef([]);
  const historyRef = useRef([]);
  const recordingRef = useRef(null);
  const recordingStreamRef = useRef(null);
  const captureFrameRef = useRef(null);
  const recordingChunkIndexRef = useRef(0);
  const recordingUploadQueueRef = useRef(Promise.resolve());
  const recordingUploadErrorRef = useRef(null);
  const recordingStartedAtRef = useRef(0);
  const localPointerRef = useRef(null);
  const cursorsRef = useRef({});
  const diagramUndoStackRef = useRef([]);
  const diagramRedoStackRef = useRef([]);
  const editingInputRef = useRef(null);
  const importInputRef = useRef(null);

  // Diagram viewport
  const latestDiagramRef = useRef(null);

  // Optimistic concurrency control for shared diagram snapshots.
  const diagramRevisionRef = useRef(0);
  const pendingDiagramUpdateRef = useRef(false);
  const pendingBaseRevisionRef = useRef(null);
  const queuedDiagramUpdateRef = useRef(null);

  const viewportRef = useRef({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  });

  const panStartRef = useRef(null);

  // Node editing and selection
  const selectedNodeRef = useRef(null);
  const nodeDragRef = useRef(null);

  const [tool, setTool] = useState('pen');
  const [color, setColor] = useState('#171717');
  const [brushSize, setBrushSize] = useState(4);
  const [connectionStatus, setConnectionStatus] = useState('Connecting');
  const [collaborators, setCollaborators] = useState([]);
  const [cursors, setCursors] = useState({});
  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [recordingState, setRecordingState] = useState('idle');
  const [recordingElapsed, setRecordingElapsed] = useState(0);
  const [recordings, setRecordings] = useState([]);
  const [recordingsLoading, setRecordingsLoading] = useState(true);
  const [recordingError, setRecordingError] = useState('');
  const [recordingNotice, setRecordingNotice] = useState('');
  const [recordingPlayback, setRecordingPlayback] = useState(null);
  const [recordingPlaybackLoading, setRecordingPlaybackLoading] = useState(false);
  const [recordingDeleteId, setRecordingDeleteId] = useState('');

  // AI diagram generation
  const [diagramPrompt, setDiagramPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [aiError, setAiError] = useState('');

  // Shared monthly AI credit balance
  const [aiCredits, setAiCredits] = useState(null);
  const [aiCreditsLoading, setAiCreditsLoading] = useState(false);
  const [aiCreditsError, setAiCreditsError] = useState('');

  // Diagram-to-code generation
  const [codeLanguage, setCodeLanguage] = useState('java');
  const [generatedCode, setGeneratedCode] = useState(null);
  const [isGeneratingCode, setIsGeneratingCode] = useState(false);
  const [codeError, setCodeError] = useState('');

  // UI state
  const [zoom, setZoom] = useState(100);
  const [hasDiagram, setHasDiagram] = useState(false);
  const [editingNode, setEditingNode] = useState(null);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [newNodeType, setNewNodeType] = useState('process');
  const [, setHistoryVersion] = useState(0);

  // New board chrome state
  const [dockTab, setDockTab] = useState(null); // null | 'ai' | 'code' | 'chat' | 'people' | 'history'
  const [popover, setPopover] = useState(null); // null | 'menu' | 'profile' | 'shortcuts'
  const [boardName, setBoardName] = useState(boardTitle);
  const savedBoardNameRef = useRef(boardTitle);
  const titleSaveTimerRef = useRef(null);
  const titleSaveQueueRef = useRef(Promise.resolve());
  const titleSaveSequenceRef = useRef(0);
  const boardScreenActiveRef = useRef(true);
  const [showGrid, setShowGrid] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('inkflow_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const darkModeRef = useRef(darkMode);

  const token = sessionStorage.getItem('inkflow_token');
  const userId = user?.id ? String(user.id) : '';
  const isConnected = connectionStatus === 'Connected';

  useEffect(() => {
    let active = true;
    if (!token || !roomId) {
      return () => { active = false; };
    }

    const loadRecordings = async () => {
      try {
        const response = await fetch(
          `${API_URL}/rooms/${encodeURIComponent(roomId)}/recordings`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || 'Unable to load recordings');
        if (active) setRecordings(Array.isArray(data) ? data : []);
      } catch (error) {
        if (active) setRecordingError(error.message || 'Unable to load recordings');
      } finally {
        if (active) setRecordingsLoading(false);
      }
    };

    loadRecordings();
    return () => { active = false; };
  }, [roomId, token]);

  useEffect(() => {
    cursorsRef.current = cursors;
  }, [cursors]);

  useEffect(() => {
    if (recordingState !== 'recording') return undefined;
    const updateElapsed = () => {
      setRecordingElapsed(Math.max(0, Math.floor((Date.now() - recordingStartedAtRef.current) / 1000)));
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 500);
    return () => window.clearInterval(timer);
  }, [recordingState]);

  useEffect(() => {
    boardScreenActiveRef.current = true;
    return () => {
      boardScreenActiveRef.current = false;
      if (recordingRef.current && recordingRef.current.state !== 'inactive') {
        try {
          recordingRef.current.stop();
        } catch {
          // The recording will be marked interrupted by the server timeout.
        }
      }
      if (titleSaveTimerRef.current !== null) {
        clearTimeout(titleSaveTimerRef.current);
        titleSaveTimerRef.current = null;
      }
    };
  }, []);

  const persistBoardName = (value) => {
    const nextTitle = String(value || '').trim().slice(0, 60);
    if (!nextTitle) {
      setBoardName(savedBoardNameRef.current);
      return Promise.resolve();
    }
    if (roomRole !== 'owner' || nextTitle === savedBoardNameRef.current) {
      return Promise.resolve();
    }

    const sequence = ++titleSaveSequenceRef.current;
    titleSaveQueueRef.current = titleSaveQueueRef.current
      .catch(() => {})
      .then(async () => {
        try {
          const response = await fetch(
            `${API_URL}/rooms/${encodeURIComponent(roomId)}`,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ title: nextTitle }),
            },
          );
          const data = await response.json();
          if (!response.ok) {
            throw new Error(data.detail || 'Unable to save board title');
          }

          if (boardScreenActiveRef.current && sequence === titleSaveSequenceRef.current) {
            savedBoardNameRef.current = data.title;
            setBoardName(data.title);
            onTitleSaved?.(data);
          }
        } catch (error) {
          if (boardScreenActiveRef.current && sequence === titleSaveSequenceRef.current) {
            setBoardName(savedBoardNameRef.current);
            console.error('Board title save failed:', error);
          }
        }
      });
    return titleSaveQueueRef.current;
  };

  const handleBoardNameChange = (value) => {
    const nextTitle = value.slice(0, 60);
    setBoardName(nextTitle);
    if (titleSaveTimerRef.current !== null) {
      clearTimeout(titleSaveTimerRef.current);
    }
    titleSaveTimerRef.current = setTimeout(() => {
      titleSaveTimerRef.current = null;
      void persistBoardName(nextTitle);
    }, 600);
  };

  const flushBoardNameSave = (value = boardName) => {
    if (titleSaveTimerRef.current !== null) {
      clearTimeout(titleSaveTimerRef.current);
      titleSaveTimerRef.current = null;
    }
    void persistBoardName(value);
  };

  // ==========================================
  // AI CREDIT BALANCE
  // ==========================================

  const refreshAICredits = useCallback(async () => {
    if (!token) {
      setAiCredits(null);
      return;
    }

    setAiCreditsLoading(true);
    setAiCreditsError('');

    try {
      const response = await fetch(`${API_URL}/ai/credits`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      const data = await response.json();

      if (!response.ok) {
        const message = typeof data.detail === 'string'
          ? data.detail
          : 'Unable to load AI credits.';
        throw new Error(message);
      }

      if (
        typeof data.credits_remaining !== 'number' ||
        typeof data.monthly_allowance !== 'number'
      ) {
        throw new Error('The AI credits response is incomplete.');
      }

      setAiCredits(data);
    } catch (error) {
      console.error('AI credits error:', error);
      setAiCreditsError(error.message || 'Unable to load AI credits.');
    } finally {
      setAiCreditsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    refreshAICredits();
  }, [refreshAICredits]);

  const clearGeneratedCode = () => {
    setGeneratedCode(null);
    setCodeError('');
  };

  // ==========================================
  // CANVAS DRAWING
  // ==========================================

  const drawLine = useCallback((event) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(event.x1, event.y1);
    ctx.lineTo(event.x2, event.y2);

    // Erase pixels instead of painting with a theme-specific paper colour.
    // This keeps eraser history correct after light/dark theme changes.
    ctx.globalCompositeOperation = event.eraser
      ? 'destination-out'
      : 'source-over';
    ctx.strokeStyle = event.eraser
      ? 'rgba(0, 0, 0, 1)'
      : (event.color || '#171717');
    ctx.lineWidth = event.lineWidth || 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }, []);

  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();

    ctx.clearRect(0, 0, rect.width, rect.height);

    // Rebuild the visible freehand strokes from the persisted event log.
    // Undo/redo events toggle whole strokes, not individual line segments.
    let lastClearIndex = -1;
    historyRef.current.forEach((event, index) => {
      if (event.type === 'clear') lastClearIndex = index;
    });

    const strokeVisibility = new Map();
    for (let index = lastClearIndex + 1; index < historyRef.current.length; index += 1) {
      const event = historyRef.current[index];
      if (event.type === 'draw' && event.stroke_id) {
        if (!strokeVisibility.has(event.stroke_id)) {
          strokeVisibility.set(event.stroke_id, true);
        }
      } else if (event.type === 'draw_undo') {
        strokeVisibility.set(event.stroke_id, false);
      } else if (event.type === 'draw_redo') {
        strokeVisibility.set(event.stroke_id, true);
      }
    }

    for (let index = lastClearIndex + 1; index < historyRef.current.length; index += 1) {
      const event = historyRef.current[index];
      if (event.type === 'draw' && (!event.stroke_id || strokeVisibility.get(event.stroke_id) !== false)) {
        drawLine(event);
      }
    }

    // Draw the latest diagram.
    if (latestDiagramRef.current) {
      drawDiagram(
        ctx,
        latestDiagramRef.current,
        viewportRef.current,
        darkModeRef.current ? 'dark' : 'light'
      );

      // Draw selection outline.
      const selectedNode =
        latestDiagramRef.current.nodes.find(
          (node) => node.id === selectedNodeRef.current
        );

      if (selectedNode) {
        ctx.save();

        ctx.translate(
          viewportRef.current.offsetX,
          viewportRef.current.offsetY
        );

        ctx.scale(
          viewportRef.current.scale,
          viewportRef.current.scale
        );

        ctx.strokeStyle = '#6366f1';
        ctx.lineWidth = 3;
        ctx.setLineDash([6, 4]);

        ctx.strokeRect(
          selectedNode.x - 5,
          selectedNode.y - 5,
          NODE_WIDTH + 10,
          NODE_HEIGHT + 10
        );

        ctx.restore();
      }
    }
  }, [drawLine]);

  useEffect(() => {
    darkModeRef.current = darkMode;
    redrawCanvas();
  }, [darkMode, redrawCanvas]);

  // ==========================================
  // DIAGRAM SNAPSHOT SYNCHRONIZATION
  // ==========================================

  const sendVersionedUpdate = (update) => {
    if (!update) return false;

    // All edits queued behind one in-flight update retain the revision from
    // which that local working copy was created. The backend can then merge
    // the complete local delta with remote changes accepted in the meantime.
    if (pendingDiagramUpdateRef.current) {
      const originalBaseRevision =
        pendingBaseRevisionRef.current ?? diagramRevisionRef.current;
      queuedDiagramUpdateRef.current = {
        ...update,
        base_revision: originalBaseRevision,
      };
      return true;
    }

    const baseRevision = Number.isFinite(Number(update.base_revision))
      ? Number(update.base_revision)
      : diagramRevisionRef.current;

    const sent = sendEvent({
      ...update,
      base_revision: baseRevision,
    });

    if (!sent) {
      console.error('Could not synchronize diagram update.');
      return false;
    }

    pendingDiagramUpdateRef.current = true;
    pendingBaseRevisionRef.current = baseRevision;
    return true;
  };

  const flushQueuedDiagramUpdate = (canRebaseClear = false) => {
    if (
      pendingDiagramUpdateRef.current ||
      !queuedDiagramUpdateRef.current
    ) {
      return;
    }

    const queuedUpdate = queuedDiagramUpdateRef.current;
    queuedDiagramUpdateRef.current = null;

    // A queued clear may follow this client's just-acknowledged edit. Rebase
    // it only when no newer remote revision was observed before the ack.
    if (queuedUpdate.type === 'clear' && canRebaseClear) {
      queuedUpdate.base_revision = diagramRevisionRef.current;
    }

    // Keep the latest local working copy visible while the server merges it.
    if (queuedUpdate.type === 'diagram' && queuedUpdate.diagram) {
      latestDiagramRef.current = queuedUpdate.diagram;
      setHasDiagram(true);
      redrawCanvas();
    } else if (queuedUpdate.type === 'clear') {
      latestDiagramRef.current = null;
      setHasDiagram(false);
      redrawCanvas();
    }

    sendVersionedUpdate(queuedUpdate);
  };

  const refreshHistoryControls = useCallback(() => {
    setHistoryVersion((version) => version + 1);
  }, []);

  const restoreDiagramHistoryAction = useCallback((event, before, after) => {
    if (
      String(event.user_id) !== userId ||
      typeof event.history_id !== 'string' ||
      !event.history_id
    ) {
      return;
    }

    if (event.history_action === 'edit') {
      diagramUndoStackRef.current.push({
        history_id: event.history_id,
        before: cloneDiagram(before),
        after: cloneDiagram(after),
      });
      if (diagramUndoStackRef.current.length > 100) {
        diagramUndoStackRef.current.shift();
      }
      diagramRedoStackRef.current = [];
    } else if (event.history_action === 'undo') {
      const actionIndex = diagramUndoStackRef.current.findIndex(
        (action) => action.history_id === event.history_id
      );
      if (actionIndex !== -1) {
        const [action] = diagramUndoStackRef.current.splice(actionIndex, 1);
        diagramRedoStackRef.current.push(action);
      }
    } else if (event.history_action === 'redo') {
      const actionIndex = diagramRedoStackRef.current.findIndex(
        (action) => action.history_id === event.history_id
      );
      if (actionIndex !== -1) {
        const [action] = diagramRedoStackRef.current.splice(actionIndex, 1);
        diagramUndoStackRef.current.push(action);
      }
    } else {
      return;
    }

    refreshHistoryControls();
  }, [userId, refreshHistoryControls]);

  const recordDiagramAction = (before, after, historyId) => {
    diagramUndoStackRef.current.push({
      history_id: historyId,
      before: cloneDiagram(before),
      after: cloneDiagram(after),
    });
    if (diagramUndoStackRef.current.length > 100) {
      diagramUndoStackRef.current.shift();
    }
    diagramRedoStackRef.current = [];
    refreshHistoryControls();
  };

  const commitDiagram = (updatedDiagram, recordHistory = true) => {
    if (!isConnected || !updatedDiagram) return false;

    const previousDiagram = cloneDiagram(latestDiagramRef.current);
    const historyId = recordHistory ? createHistoryId() : null;
    const diagramEvent = {
      type: 'diagram',
      diagram: updatedDiagram,
      ...(historyId ? { history_action: 'edit', history_id: historyId } : {}),
    };

    const sent = sendVersionedUpdate(diagramEvent);

    if (!sent) return false;

    latestDiagramRef.current = updatedDiagram;
    historyRef.current.push(diagramEvent);
    if (recordHistory) recordDiagramAction(previousDiagram, updatedDiagram, historyId);

    clearGeneratedCode();
    setHasDiagram(true);
    redrawCanvas();

    return true;
  };

  const commitHistoryResult = (updatedDiagram, historyAction, historyId) => {
    if (!isConnected) return false;
    const event = updatedDiagram
      ? {
          type: 'diagram',
          diagram: updatedDiagram,
          history_action: historyAction,
          history_id: historyId,
        }
      : {
          type: 'clear',
          history_action: historyAction,
          history_id: historyId,
        };
    if (!sendVersionedUpdate(event)) return false;

    latestDiagramRef.current = cloneDiagram(updatedDiagram);
    setHasDiagram(Boolean(updatedDiagram));
    selectedNodeRef.current = null;
    setSelectedNodeId(null);
    setEditingNode(null);
    clearGeneratedCode();
    redrawCanvas();
    return true;
  };

  const undoDiagram = () => {
    if (!isConnected || pendingDiagramUpdateRef.current || queuedDiagramUpdateRef.current) return;
    const action = diagramUndoStackRef.current.pop();
    if (!action) return;
    const current = cloneDiagram(latestDiagramRef.current);
    const mode = action.before === null ? 'undo-create' : action.after === null ? 'undo-clear' : 'normal';
    const updated = applyDiagramTransition(current, action.after, action.before, mode);
    if (valuesEqual(updated, current) || !commitHistoryResult(updated, 'undo', action.history_id)) {
      diagramUndoStackRef.current.push(action);
      refreshHistoryControls();
      return;
    }
    diagramRedoStackRef.current.push(action);
    refreshHistoryControls();
  };

  const redoDiagram = () => {
    if (!isConnected || pendingDiagramUpdateRef.current || queuedDiagramUpdateRef.current) return;
    const action = diagramRedoStackRef.current.pop();
    if (!action) return;
    const current = cloneDiagram(latestDiagramRef.current);
    const mode = action.after === null ? 'redo-clear' : action.before === null ? 'redo-create' : 'normal';
    const updated = applyDiagramTransition(current, action.before, action.after, mode);
    if (valuesEqual(updated, current) || !commitHistoryResult(updated, 'redo', action.history_id)) {
      diagramRedoStackRef.current.push(action);
      refreshHistoryControls();
      return;
    }
    diagramUndoStackRef.current.push(action);
    refreshHistoryControls();
  };

  const undoFreehand = () => {
    if (!isConnected || drawingRef.current) return;
    const strokeId = freehandUndoStackRef.current.pop();
    if (!strokeId) return;

    if (!sendEvent({ type: 'draw_undo', stroke_id: strokeId })) {
      freehandUndoStackRef.current.push(strokeId);
      return;
    }

    historyRef.current.push({ type: 'draw_undo', stroke_id: strokeId, user_id: userId });
    freehandRedoStackRef.current.push(strokeId);
    redrawCanvas();
    refreshHistoryControls();
  };

  const redoFreehand = () => {
    if (!isConnected || drawingRef.current) return;
    const strokeId = freehandRedoStackRef.current.pop();
    if (!strokeId) return;

    if (!sendEvent({ type: 'draw_redo', stroke_id: strokeId })) {
      freehandRedoStackRef.current.push(strokeId);
      return;
    }

    historyRef.current.push({ type: 'draw_redo', stroke_id: strokeId, user_id: userId });
    freehandUndoStackRef.current.push(strokeId);
    redrawCanvas();
    refreshHistoryControls();
  };

  // ==========================================
  // DIAGRAM VIEWPORT CONTROLS
  // ==========================================

  const updateViewport = (nextViewport) => {
    viewportRef.current = nextViewport;
    setZoom(Math.round(nextViewport.scale * 100));
    redrawCanvas();
  };

  const fitDiagram = () => {
    const canvas = canvasRef.current;
    const diagram = latestDiagramRef.current;

    if (!canvas || !diagram) return;

    const rect = canvas.getBoundingClientRect();

    const nextViewport = fitDiagramToViewport(
      diagram,
      rect.width,
      rect.height
    );

    updateViewport(nextViewport);
  };

  const changeZoom = (amount) => {
    const canvas = canvasRef.current;

    if (!canvas || !latestDiagramRef.current) return;

    const rect = canvas.getBoundingClientRect();
    const current = viewportRef.current;

    const nextScale = Math.min(
      3,
      Math.max(0.25, current.scale + amount)
    );

    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const ratio = nextScale / current.scale;

    updateViewport({
      scale: nextScale,
      offsetX:
        centerX - (centerX - current.offsetX) * ratio,
      offsetY:
        centerY - (centerY - current.offsetY) * ratio,
    });
  };

  const handleCanvasWheel = (event) => {
    if (!latestDiagramRef.current) return;

    event.preventDefault();

    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const current = viewportRef.current;

    const pointerX = event.clientX - rect.left;
    const pointerY = event.clientY - rect.top;

    const factor = event.deltaY < 0 ? 1.1 : 0.9;

    const nextScale = Math.min(
      3,
      Math.max(0.25, current.scale * factor)
    );

    const ratio = nextScale / current.scale;

    updateViewport({
      scale: nextScale,
      offsetX:
        pointerX - (pointerX - current.offsetX) * ratio,
      offsetY:
        pointerY - (pointerY - current.offsetY) * ratio,
    });
  };

  // ==========================================
  // WEBSOCKET MESSAGE SENDER
  // ==========================================

  const sendEvent = useCallback((data) => {
    const ws = wsRef.current;

    if (ws?.readyState !== WebSocket.OPEN) {
      return false;
    }

    ws.send(JSON.stringify(data));
    return true;
  }, []);

  useEffect(() => {
    const handleHistoryShortcut = (event) => {
      const target = event.target;
      const isTyping = target && (
        target.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
      );
      if (isTyping || !(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === 'z' && !event.shiftKey) {
        event.preventDefault();
        if (freehandUndoStackRef.current.length) undoFreehand();
        else undoDiagram();
      } else if (
        event.key.toLowerCase() === 'y' ||
        (event.key.toLowerCase() === 'z' && event.shiftKey)
      ) {
        event.preventDefault();
        if (freehandRedoStackRef.current.length) redoFreehand();
        else redoDiagram();
      }
    };
    window.addEventListener('keydown', handleHistoryShortcut);
    return () => window.removeEventListener('keydown', handleHistoryShortcut);
  });

  // ==========================================
  // WEBSOCKET CONNECTION + AUTOMATIC RECONNECT
  // ==========================================

  useEffect(() => {
    if (!userId || !token) {
      setConnectionStatus('Authentication required');
      return;
    }

    let active = true;
    let currentSocket = null;
    reconnectAttemptsRef.current = 0;

    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    const resetRoomStateForReplay = () => {
      historyRef.current = [];
      freehandUndoStackRef.current = [];
      freehandRedoStackRef.current = [];
      activeStrokeIdRef.current = null;
      diagramUndoStackRef.current = [];
      diagramRedoStackRef.current = [];
      refreshHistoryControls();
      latestDiagramRef.current = null;
      diagramRevisionRef.current = 0;
      pendingDiagramUpdateRef.current = false;
      pendingBaseRevisionRef.current = null;
      queuedDiagramUpdateRef.current = null;
      selectedNodeRef.current = null;
      nodeDragRef.current = null;
      drawingRef.current = false;
      lastPointRef.current = null;
      panStartRef.current = null;

      viewportRef.current = {
        scale: 1,
        offsetX: 0,
        offsetY: 0,
      };

      const canvas = canvasRef.current;

      if (canvas) {
        const ctx = canvas.getContext('2d');
        const rect = canvas.getBoundingClientRect();
        ctx.clearRect(0, 0, rect.width, rect.height);
      }

      setZoom(100);
      setHasDiagram(false);
      setEditingNode(null);
      setSelectedNodeId(null);
      setMessages([]);
      setCollaborators([]);
      setCursors({});
      clearGeneratedCode();
    };

    const scheduleReconnect = (closeCode = null) => {
      if (!active) return;

      // A policy close means the token is invalid/expired or access was denied.
      // Retrying cannot fix an authentication or room-membership failure.
      if (closeCode === 1008) {
        setConnectionStatus('Authentication required');
        return;
      }

      if (reconnectTimerRef.current !== null) return;

      const delay = Math.min(
        1000 * (2 ** reconnectAttemptsRef.current),
        15000
      );

      reconnectAttemptsRef.current += 1;
      setConnectionStatus('Reconnecting');

      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (!active) return;

      resetRoomStateForReplay();
      setConnectionStatus(
        reconnectAttemptsRef.current === 0 ? 'Connecting' : 'Reconnecting'
      );

      let ws;

      try {
        ws = new WebSocket(
          `${WS_URL}/ws/${encodeURIComponent(roomId)}` +
          `?color=${encodeURIComponent(PARTICIPANT_COLOR)}`
        );
      } catch (error) {
        console.error('WebSocket creation failed:', error);
        scheduleReconnect();
        return;
      }

      currentSocket = ws;
      wsRef.current = ws;

      ws.onopen = () => {
        if (!active || currentSocket !== ws) return;

        // Authenticate as the first WebSocket message. The JWT is no longer
        // exposed in the WebSocket URL, where it could be logged or recorded.
        try {
          ws.send(JSON.stringify({
            type: 'auth',
            token,
          }));
        } catch (error) {
          console.error('WebSocket authentication message failed:', error);
          ws.close(1008, 'Authentication failed');
          return;
        }

        // The room is not ready until authentication succeeds, history replay
        // finishes, and the backend sends sync_complete.
        setConnectionStatus('Synchronizing');
      };

      ws.onmessage = (message) => {
        if (!active || currentSocket !== ws) return;

        try {
          const data = JSON.parse(message.data);

          if (data.type === 'sync_complete') {
            diagramRevisionRef.current =
              Number.isFinite(Number(data.diagram_revision))
                ? Number(data.diagram_revision)
                : diagramRevisionRef.current;

            reconnectAttemptsRef.current = 0;
            setConnectionStatus('Connected');
            return;
          }

          // The server returns the authoritative merged snapshot. Apply it
          // before flushing any queued local edit based on the same old base.
          if (data.type === 'diagram_ack') {
            const acknowledgedRevision = Number(data.revision);
            const latestKnownRevision = diagramRevisionRef.current;
            const acknowledgementIsLatest =
              Number.isFinite(acknowledgedRevision) &&
              acknowledgedRevision >= latestKnownRevision;

            if (Number.isFinite(acknowledgedRevision)) {
              diagramRevisionRef.current = Math.max(
                latestKnownRevision,
                acknowledgedRevision
              );
            }

            // Never replace a newer remote update with an older ack snapshot.
            if (acknowledgementIsLatest) {
              if (data.event_type === 'clear') {
                latestDiagramRef.current = null;
                setHasDiagram(false);
              } else if (data.diagram) {
                latestDiagramRef.current = data.diagram;
                setHasDiagram(true);
              }
            }

            pendingDiagramUpdateRef.current = false;
            pendingBaseRevisionRef.current = null;
            refreshHistoryControls();
            redrawCanvas();
            flushQueuedDiagramUpdate(acknowledgementIsLatest);
            return;
          }

          // A stale snapshot was rejected. Restore the authoritative version
          // from the server instead of silently overwriting another user's work.
          if (data.type === 'diagram_conflict') {
            if (Number.isFinite(Number(data.revision))) {
              diagramRevisionRef.current = Number(data.revision);
            }

            pendingDiagramUpdateRef.current = false;
            pendingBaseRevisionRef.current = null;
            queuedDiagramUpdateRef.current = null;
            // The optimistic local action was rejected; discard its local history.
            diagramUndoStackRef.current = [];
            diagramRedoStackRef.current = [];
            refreshHistoryControls();
            latestDiagramRef.current = data.diagram || null;
            selectedNodeRef.current = null;
            nodeDragRef.current = null;

            setSelectedNodeId(null);
            setEditingNode(null);
            clearGeneratedCode();
            setHasDiagram(Boolean(data.diagram));

            if (data.diagram) {
              const canvas = canvasRef.current;

              if (canvas) {
                const rect = canvas.getBoundingClientRect();
                viewportRef.current = fitDiagramToViewport(
                  data.diagram,
                  rect.width,
                  rect.height
                );
                setZoom(Math.round(viewportRef.current.scale * 100));
              }
            }

            console.warn(
              'A simultaneous edit was detected. The board has been refreshed with the latest saved version.'
            );
            redrawCanvas();
            return;
          }

          // Drawing synchronization
          if (data.type === 'draw') {
            historyRef.current.push(data);
            if (data.user_id && String(data.user_id) === userId && data.stroke_id &&
                !freehandUndoStackRef.current.includes(data.stroke_id)) {
              freehandUndoStackRef.current.push(data.stroke_id);
              freehandRedoStackRef.current = freehandRedoStackRef.current.filter(
                (strokeId) => strokeId !== data.stroke_id
              );
            }
            drawLine(data);
            refreshHistoryControls();
          }

          if (data.type === 'draw_undo' || data.type === 'draw_redo') {
            historyRef.current.push(data);
            if (String(data.user_id) === userId) {
              if (data.type === 'draw_undo') {
                freehandUndoStackRef.current = freehandUndoStackRef.current.filter(
                  (strokeId) => strokeId !== data.stroke_id
                );
                if (!freehandRedoStackRef.current.includes(data.stroke_id)) {
                  freehandRedoStackRef.current.push(data.stroke_id);
                }
              } else {
                freehandRedoStackRef.current = freehandRedoStackRef.current.filter(
                  (strokeId) => strokeId !== data.stroke_id
                );
                if (!freehandUndoStackRef.current.includes(data.stroke_id)) {
                  freehandUndoStackRef.current.push(data.stroke_id);
                }
              }
            }
            redrawCanvas();
            refreshHistoryControls();
          }

          // Clear board synchronization
          if (data.type === 'clear') {
            const previousDiagram = cloneDiagram(latestDiagramRef.current);
            freehandUndoStackRef.current = [];
            freehandRedoStackRef.current = [];
            activeStrokeIdRef.current = null;

            if (
              data.history_action === 'undo' &&
              String(data.user_id) === userId
            ) {
              restoreDiagramHistoryAction(data, previousDiagram, null);
            } else {
              diagramUndoStackRef.current = [];
              diagramRedoStackRef.current = [];
            }
            refreshHistoryControls();
            if (Number.isFinite(Number(data.revision))) {
              diagramRevisionRef.current = Number(data.revision);
            }

            historyRef.current.push(data);

            latestDiagramRef.current = null;
            selectedNodeRef.current = null;
            nodeDragRef.current = null;

            clearGeneratedCode();
            setHasDiagram(false);
            setEditingNode(null);
            setSelectedNodeId(null);

            const canvas = canvasRef.current;

            if (canvas) {
              const ctx = canvas.getContext('2d');
              const rect = canvas.getBoundingClientRect();

              ctx.clearRect(0, 0, rect.width, rect.height);
            }
          }

          // Diagram synchronization
          if (data.type === 'diagram') {
            const previousDiagram = cloneDiagram(latestDiagramRef.current);
            if (Number.isFinite(Number(data.revision))) {
              diagramRevisionRef.current = Number(data.revision);
            }

            historyRef.current.push(data);
            restoreDiagramHistoryAction(data, previousDiagram, data.diagram);

            latestDiagramRef.current = data.diagram;
            selectedNodeRef.current = null;
            nodeDragRef.current = null;

            clearGeneratedCode();
            setHasDiagram(true);
            setEditingNode(null);
            setSelectedNodeId(null);

            const canvas = canvasRef.current;

            if (canvas) {
              const rect = canvas.getBoundingClientRect();

              viewportRef.current = fitDiagramToViewport(
                data.diagram,
                rect.width,
                rect.height
              );

              setZoom(
                Math.round(viewportRef.current.scale * 100)
              );

              redrawCanvas();
            }
          }

          // Remote cursors
          if (data.type === 'cursor') {
            if (String(data.user_id) !== userId) {
              setCursors((previous) => ({
                ...previous,
                [data.user_id]: {
                  x: data.x,
                  y: data.y,
                  username: data.username,
                  color: data.color,
                },
              }));
            }
          }

          // Collaborator presence
          if (data.type === 'presence') {
            setCollaborators(data.users || []);

            const activeIds = new Set(
              (data.users || []).map(
                (person) => String(person.user_id)
              )
            );

            setCursors((previous) => {
              const updated = {};

              Object.entries(previous).forEach(([id, cursor]) => {
                if (activeIds.has(String(id))) {
                  updated[id] = cursor;
                }
              });

              return updated;
            });
          }

          // Chat messages
          if (data.type === 'chat') {
            setMessages((previous) => {
              if (
                data.id &&
                previous.some((msg) => msg.id === data.id)
              ) {
                return previous;
              }

              return [...previous, data];
            });
          }

          if (data.type === 'error') {
            console.error('Server error:', data.message);
          }

        } catch (error) {
          console.error('Message handling error:', error);
        }
      };

      ws.onerror = () => {
        if (!active || currentSocket !== ws) return;
        setConnectionStatus('Connection error');
      };

      ws.onclose = (event) => {
        if (currentSocket !== ws) return;

        if (wsRef.current === ws) {
          wsRef.current = null;
        }

        if (!active) return;

        scheduleReconnect(event.code);
      };
    };

    connect();

    return () => {
      active = false;

      if (reconnectTimerRef.current !== null) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }

      const socket = currentSocket;
      currentSocket = null;

      if (wsRef.current === socket) {
        wsRef.current = null;
      }

      if (socket && socket.readyState < WebSocket.CLOSING) {
        socket.close(1000, 'Room view closed');
      }
    };

  }, [
    roomId,
    token,
    userId,
    drawLine,
    redrawCanvas,
    refreshHistoryControls,
    restoreDiagramHistoryAction,
  ]);

  // ==========================================
  // CANVAS RESIZING
  // ==========================================

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let previousWidth = 0;
    let previousHeight = 0;

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const nextWidth = Math.round(rect.width * dpr);
      const nextHeight = Math.round(rect.height * dpr);

      // Avoid resetting the canvas bitmap when its dimensions did not change.
      if (canvas.width === nextWidth && canvas.height === nextHeight) {
        return;
      }

      // Keep the diagram's current centre anchored when the available canvas
      // size changes. A resize must not behave like a Fit-to-screen action.
      if (previousWidth > 0 && previousHeight > 0) {
        const widthDelta = rect.width - previousWidth;
        const heightDelta = rect.height - previousHeight;
        viewportRef.current = {
          ...viewportRef.current,
          offsetX: viewportRef.current.offsetX + widthDelta / 2,
          offsetY: viewportRef.current.offsetY + heightDelta / 2,
        };
      }

      previousWidth = rect.width;
      previousHeight = rect.height;

      canvas.width = nextWidth;
      canvas.height = nextHeight;

      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      redrawCanvas();
    };

    resizeCanvas();

    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(canvas);

    return () => observer.disconnect();

  }, [redrawCanvas]);

  // ==========================================
  // CANVAS POINTER POSITION
  // ==========================================

  const getCanvasPosition = (event) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;

    const rect = canvas.getBoundingClientRect();

    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  };

  // ==========================================
  // NODE HIT TESTING
  // ==========================================

  const getNodeAtPosition = (point) => {
    const diagram = latestDiagramRef.current;
    if (!diagram || !point) return null;

    const viewport = viewportRef.current;

    const diagramX =
      (point.x - viewport.offsetX) / viewport.scale;

    const diagramY =
      (point.y - viewport.offsetY) / viewport.scale;

    return [...diagram.nodes]
      .reverse()
      .find(
        (node) =>
          diagramX >= node.x &&
          diagramX <= node.x + NODE_WIDTH &&
          diagramY >= node.y &&
          diagramY <= node.y + NODE_HEIGHT
      ) || null;
  };

  // ==========================================
  // ADD NODE
  // ==========================================

  const addNode = () => {
    if (!isConnected) return;

    const diagram = latestDiagramRef.current;

    if (!diagram) {
      alert('Generate a diagram first before adding nodes.');
      return;
    }

    if (diagram.nodes.length >= 100) {
      alert('Maximum of 100 nodes reached.');
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const viewport = viewportRef.current;

    const centerX =
      (rect.width / 2 - viewport.offsetX) / viewport.scale;

    const centerY =
      (rect.height / 2 - viewport.offsetY) / viewport.scale;

    const offset = (diagram.nodes.length % 5) * 35;

    const newNode = {
      id:
        typeof crypto !== 'undefined' &&
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `node-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      type: newNodeType,
      label:
        NODE_TYPES.find((type) => type.value === newNodeType)?.label ||
        'New Node',
      x: Math.max(0, Math.round(centerX - NODE_WIDTH / 2 + offset)),
      y: Math.max(0, Math.round(centerY - NODE_HEIGHT / 2 + offset)),
    };

    const updatedDiagram = {
      ...diagram,
      nodes: [...diagram.nodes, newNode],
    };

    const sent = commitDiagram(updatedDiagram);

    if (!sent) return;

    selectedNodeRef.current = newNode.id;
    setSelectedNodeId(newNode.id);
    setEditingNode(null);
    setTool('select');

    redrawCanvas();
  };

  // ==========================================
  // DELETE SELECTED NODE
  // ==========================================

  const deleteSelectedNode = () => {
    if (!isConnected) return;

    const diagram = latestDiagramRef.current;
    const nodeId = selectedNodeRef.current;

    if (!diagram || !nodeId) return;

    const nodeExists = diagram.nodes.some(
      (node) => node.id === nodeId
    );

    if (!nodeExists) return;

    const updatedDiagram = {
      ...diagram,
      nodes: diagram.nodes.filter(
        (node) => node.id !== nodeId
      ),
      edges: diagram.edges.filter(
        (edge) =>
          edge.source !== nodeId &&
          edge.target !== nodeId
      ),
    };

    const sent = commitDiagram(updatedDiagram);

    if (!sent) return;

    selectedNodeRef.current = null;
    setSelectedNodeId(null);
    setEditingNode(null);

    redrawCanvas();
  };

  // ==========================================
  // NODE TEXT EDITING
  // ==========================================

  const handleNodeDoubleClick = (event) => {
    if (!isConnected || tool !== 'select') return;

    event.preventDefault();
    event.stopPropagation();

    const point = getCanvasPosition(event);
    const clickedNode = getNodeAtPosition(point);

    if (!clickedNode) return;

    selectedNodeRef.current = clickedNode.id;
    setSelectedNodeId(clickedNode.id);

    setEditingNode({
      nodeId: clickedNode.id,
      label: clickedNode.label || '',
    });

    redrawCanvas();
  };

  const saveNodeLabel = () => {
    if (!editingNode) return;

    const diagram = latestDiagramRef.current;

    if (!diagram) {
      setEditingNode(null);
      return;
    }

    const newLabel = editingNode.label.trim();

    if (!newLabel) {
      setEditingNode(null);
      return;
    }

    const updatedDiagram = {
      ...diagram,
      nodes: diagram.nodes.map((node) =>
        node.id === editingNode.nodeId
          ? { ...node, label: newLabel }
          : node
      ),
    };

    const sent = commitDiagram(updatedDiagram);

    if (sent) {
      selectedNodeRef.current = editingNode.nodeId;
      setSelectedNodeId(editingNode.nodeId);
    }

    setEditingNode(null);
    redrawCanvas();
  };

  const cancelNodeEdit = () => {
    setEditingNode(null);
    redrawCanvas();
  };

  const handleEditKeyDown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveNodeLabel();
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      cancelNodeEdit();
    }
  };

  // ==========================================
  // POINTER DOWN
  // ==========================================

  const handlePointerDown = (event) => {
    if (!isConnected) return;

    event.preventDefault();

    const canvas = canvasRef.current;
    if (!canvas) return;

    const point = getCanvasPosition(event);
    if (!point) return;
    localPointerRef.current = { ...point, color: PARTICIPANT_COLOR, pressed: true };

    // Select and drag individual nodes.
    if (tool === 'select') {
      const diagram = latestDiagramRef.current;

      if (!diagram) return;

      canvas.setPointerCapture(event.pointerId);

      const clickedNode = getNodeAtPosition(point);

      selectedNodeRef.current = clickedNode?.id || null;
      setSelectedNodeId(clickedNode?.id || null);
      setEditingNode(null);

      if (clickedNode) {
        const viewport = viewportRef.current;

        const diagramX =
          (point.x - viewport.offsetX) / viewport.scale;

        const diagramY =
          (point.y - viewport.offsetY) / viewport.scale;

        nodeDragRef.current = {
          nodeId: clickedNode.id,
          startX: diagramX,
          startY: diagramY,
          originalX: clickedNode.x,
          originalY: clickedNode.y,
        };
      } else {
        nodeDragRef.current = null;
      }

      redrawCanvas();
      return;
    }

    // Pan entire diagram.
    if (tool === 'pan') {
      canvas.setPointerCapture(event.pointerId);

      panStartRef.current = {
        x: point.x,
        y: point.y,
        offsetX: viewportRef.current.offsetX,
        offsetY: viewportRef.current.offsetY,
      };

      return;
    }

    // Pen and eraser.
    canvas.setPointerCapture(event.pointerId);

    drawingRef.current = true;
    lastPointRef.current = point;
    activeStrokeIdRef.current = (
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `stroke-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );

    const drawEvent = {
      type: 'draw',
      stroke_id: activeStrokeIdRef.current,
      user_id: userId,
      x1: point.x,
      y1: point.y,
      x2: point.x + 0.1,
      y2: point.y + 0.1,
      color: tool === 'eraser' ? '#ffffff' : (darkMode && color === '#171717' ? '#f8fafc' : color),
      eraser: tool === 'eraser',
      lineWidth: tool === 'eraser' ? brushSize * 3 : brushSize,
    };

    drawLine(drawEvent);
    historyRef.current.push(drawEvent);
    sendEvent(drawEvent);
  };

  // ==========================================
  // POINTER MOVE
  // ==========================================

  const handlePointerMove = (event) => {
    const point = getCanvasPosition(event);
    if (!point) return;
    localPointerRef.current = {
      ...point,
      color: PARTICIPANT_COLOR,
      pressed: Boolean(drawingRef.current || nodeDragRef.current || panStartRef.current),
    };

    sendEvent({
      type: 'cursor',
      x: point.x,
      y: point.y,
    });

    // Drag selected node.
    if (tool === 'select' && nodeDragRef.current) {
      const drag = nodeDragRef.current;
      const viewport = viewportRef.current;

      const diagramX =
        (point.x - viewport.offsetX) / viewport.scale;

      const diagramY =
        (point.y - viewport.offsetY) / viewport.scale;

      const deltaX = diagramX - drag.startX;
      const deltaY = diagramY - drag.startY;

      latestDiagramRef.current = {
        ...latestDiagramRef.current,
        nodes: latestDiagramRef.current.nodes.map((node) =>
          node.id === drag.nodeId
            ? {
                ...node,
                x: Math.max(0, drag.originalX + deltaX),
                y: Math.max(0, drag.originalY + deltaY),
              }
            : node
        ),
      };

      redrawCanvas();
      return;
    }

    // Pan diagram.
    if (tool === 'pan' && panStartRef.current) {
      const start = panStartRef.current;

      viewportRef.current = {
        ...viewportRef.current,
        offsetX: start.offsetX + point.x - start.x,
        offsetY: start.offsetY + point.y - start.y,
      };

      redrawCanvas();
      return;
    }

    // Continue pen or eraser.
    if (!drawingRef.current || !lastPointRef.current) {
      return;
    }

    const previous = lastPointRef.current;

    const drawEvent = {
      type: 'draw',
      stroke_id: activeStrokeIdRef.current,
      user_id: userId,
      x1: previous.x,
      y1: previous.y,
      x2: point.x,
      y2: point.y,
      color: tool === 'eraser' ? '#ffffff' : (darkMode && color === '#171717' ? '#f8fafc' : color),
      eraser: tool === 'eraser',
      lineWidth: tool === 'eraser' ? brushSize * 3 : brushSize,
    };

    drawLine(drawEvent);
    historyRef.current.push(drawEvent);
    sendEvent(drawEvent);

    lastPointRef.current = point;
  };

  // ==========================================
  // STOP POINTER ACTION
  // ==========================================

  const stopDrawing = () => {
    const completedStrokeId = activeStrokeIdRef.current;
    const completedDrawing = drawingRef.current;
    drawingRef.current = false;
    lastPointRef.current = null;
    activeStrokeIdRef.current = null;
    panStartRef.current = null;
    if (localPointerRef.current) {
      localPointerRef.current = { ...localPointerRef.current, pressed: false };
    }

    if (completedDrawing && completedStrokeId) {
      freehandUndoStackRef.current.push(completedStrokeId);
      freehandRedoStackRef.current = [];
      refreshHistoryControls();
    }

    // Save and synchronize moved node.
    if (nodeDragRef.current) {
      nodeDragRef.current = null;

      const diagram = latestDiagramRef.current;

      if (diagram) {
        commitDiagram(diagram);
      }

      redrawCanvas();
    }
  };

  // ==========================================
  // ADD TEST DIAGRAM
  // ==========================================

  const addTestDiagram = () => {
    if (!isConnected) return;

    const diagram = {
      title: 'Login Flow',
      diagram_type: 'flowchart',
      nodes: [
        {
          id: 'n1',
          type: 'start',
          label: 'Start',
          x: 100,
          y: 50,
        },
        {
          id: 'n2',
          type: 'process',
          label: 'Enter Credentials',
          x: 100,
          y: 170,
        },
        {
          id: 'n3',
          type: 'decision',
          label: 'Valid Credentials?',
          x: 100,
          y: 290,
        },
        {
          id: 'n4',
          type: 'end',
          label: 'Dashboard',
          x: 350,
          y: 410,
        },
        {
          id: 'n5',
          type: 'output',
          label: 'Show Error',
          x: 100,
          y: 410,
        },
      ],
      edges: [
        { id: 'e1', source: 'n1', target: 'n2' },
        { id: 'e2', source: 'n2', target: 'n3' },
        {
          id: 'e3',
          source: 'n3',
          target: 'n4',
          label: 'Yes',
        },
        {
          id: 'e4',
          source: 'n3',
          target: 'n5',
          label: 'No',
        },
      ],
    };

    const sent = commitDiagram(diagram);

    if (!sent) {
      console.error(
        'Diagram could not be sent. WebSocket is not connected.'
      );
      return;
    }

    selectedNodeRef.current = null;
    setSelectedNodeId(null);
    setEditingNode(null);

    fitDiagram();
  };

  // ==========================================
  // AI DIAGRAM GENERATION
  // ==========================================

  const generateDiagram = async (event) => {
    event.preventDefault();

    const prompt = diagramPrompt.trim();

    if (!prompt || !isConnected || isGenerating) return;

    setIsGenerating(true);
    setAiError('');

    try {
      const response = await fetch(`${API_URL}/ai/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ prompt }),
      });

      const data = await response.json();

      if (!response.ok) {
        const message =
          typeof data.detail === 'string'
            ? data.detail
            : JSON.stringify(data.detail);

        throw new Error(message || 'Diagram generation failed.');
      }

      const sent = commitDiagram(data);

      if (!sent) {
        throw new Error('Board disconnected. Please try again.');
      }

      selectedNodeRef.current = null;
      setSelectedNodeId(null);
      setEditingNode(null);

      fitDiagram();

      setDiagramPrompt('');

    } catch (error) {
      console.error('AI diagram generation error:', error);
      setAiError(error.message || 'Something went wrong.');
    } finally {
      setIsGenerating(false);
      await refreshAICredits();
    }
  };

  // ==========================================
  // DIAGRAM-TO-CODE GENERATION
  // ==========================================

  const generateCode = async () => {
    const diagram = latestDiagramRef.current;

    if (!diagram) {
      setCodeError('Generate or open a diagram before generating code.');
      return;
    }

    if (!isConnected || isGeneratingCode) return;

    setIsGeneratingCode(true);
    setCodeError('');
    setGeneratedCode(null);

    try {
      const response = await fetch(`${API_URL}/ai/generate-code`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          diagram,
          language: codeLanguage,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        const message =
          typeof data.detail === 'string'
            ? data.detail
            : JSON.stringify(data.detail);

        throw new Error(message || 'Code generation failed.');
      }

      if (!data.code || !data.filename) {
        throw new Error('The server returned an incomplete code response.');
      }

      setGeneratedCode(data);
    } catch (error) {
      console.error('Diagram-to-code generation error:', error);
      setCodeError(error.message || 'Something went wrong.');
    } finally {
      setIsGeneratingCode(false);
      await refreshAICredits();
    }
  };

  const handleCodeLanguageChange = (event) => {
    const nextLanguage = event.target.value;

    setCodeLanguage(nextLanguage);
    clearGeneratedCode();
  };

  const copyGeneratedCode = async () => {
    if (!generatedCode?.code) return;

    try {
      await navigator.clipboard.writeText(generatedCode.code);
      setCodeError('');
      alert('Code copied to clipboard!');
    } catch (error) {
      console.error('Could not copy generated code:', error);
      setCodeError('Could not copy code. Check your browser clipboard permissions.');
    }
  };

  const downloadGeneratedCode = () => {
    if (!generatedCode?.code || !generatedCode?.filename) return;

    const blob = new Blob(
      [generatedCode.code],
      {
        type: 'text/plain;charset=utf-8',
      }
    );

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = generatedCode.filename;

    document.body.appendChild(link);
    link.click();
    link.remove();

    URL.revokeObjectURL(url);
  };

  // ==========================================
  // CLEAR CANVAS
  // ==========================================

  const clearBoard = () => {
    if (!isConnected) return;

    if (!window.confirm('Clear the board for everyone?')) return;

    const clearEvent = { type: 'clear' };
    const sent = sendVersionedUpdate(clearEvent);

    if (!sent) {
      console.error('Could not clear the board because the connection is unavailable.');
      return;
    }

    const canvas = canvasRef.current;

    if (canvas) {
      const ctx = canvas.getContext('2d');
      const rect = canvas.getBoundingClientRect();

      ctx.clearRect(0, 0, rect.width, rect.height);
    }

    historyRef.current.push(clearEvent);
    freehandUndoStackRef.current = [];
    freehandRedoStackRef.current = [];
    activeStrokeIdRef.current = null;
    diagramUndoStackRef.current = [];
    diagramRedoStackRef.current = [];
    refreshHistoryControls();

    latestDiagramRef.current = null;
    selectedNodeRef.current = null;
    nodeDragRef.current = null;

    clearGeneratedCode();
    setHasDiagram(false);
    setEditingNode(null);
    setSelectedNodeId(null);
  };

  // ==========================================
  // CHAT
  // ==========================================

  const sendChatMessage = (event) => {
    event.preventDefault();

    const message = chatInput.trim();

    if (!message || !isConnected) return;

    sendEvent({
      type: 'chat',
      message,
    });

    setChatInput('');
  };

  // ==========================================
  // COPY ROOM ID
  // ==========================================

  const copyRoomId = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      alert('Room ID copied!');
    } catch (error) {
      console.error('Could not copy room ID:', error);
    }
  };

  const formatRecordingDuration = (seconds) => {
    const minutes = Math.floor(seconds / 60).toString().padStart(2, '0');
    const remainder = (seconds % 60).toString().padStart(2, '0');
    return `${minutes}:${remainder}`;
  };

  const refreshRecordings = async () => {
    if (!token) return;
    setRecordingsLoading(true);
    try {
      const response = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/recordings`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Unable to refresh recordings');
      if (boardScreenActiveRef.current) {
        setRecordings(Array.isArray(data) ? data : []);
        setRecordingError('');
      }
    } catch (error) {
      if (boardScreenActiveRef.current) {
        setRecordingError(error.message || 'Unable to refresh recordings');
      }
    } finally {
      if (boardScreenActiveRef.current) setRecordingsLoading(false);
    }
  };

  const uploadRecordingChunk = async (recordingId, index, blob) => {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch(
          `${API_URL}/recordings/${encodeURIComponent(recordingId)}/chunks/${index}`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': blob.type || 'video/webm',
            },
            body: blob,
          },
        );
        if (response.ok) return;
        const data = await response.json().catch(() => ({}));
        const error = new Error(data.detail || 'Unable to upload recording data');
        if ([400, 401, 403, 404, 409, 413, 415, 422].includes(response.status)) {
          error.permanent = true;
          throw error;
        }
        lastError = error;
      } catch (error) {
        lastError = error;
        if (error.permanent) throw error;
      }
      if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 500 * (attempt + 1)));
    }
    throw lastError || new Error('Unable to upload recording data');
  };

  const finalizeRecording = async (recordingId) => {
    if (recordingState !== 'stopping' && boardScreenActiveRef.current) {
      setRecordingState('stopping');
    }
    if (captureFrameRef.current !== null) {
      cancelAnimationFrame(captureFrameRef.current);
      captureFrameRef.current = null;
    }
    if (recordingStreamRef.current) {
      recordingStreamRef.current.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
    }

    try {
      await recordingUploadQueueRef.current;
      if (recordingUploadErrorRef.current) throw recordingUploadErrorRef.current;

      const response = await fetch(
        `${API_URL}/recordings/${encodeURIComponent(recordingId)}/stop`,
        { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Unable to finalize recording');
      if (boardScreenActiveRef.current) {
        setRecordings((previous) => [data, ...previous.filter((item) => item.id !== data.id)]);
        setRecordingNotice(`Recording saved: ${data.title}`);
        setRecordingError('');
      }
    } catch (error) {
      try {
        await fetch(
          `${API_URL}/recordings/${encodeURIComponent(recordingId)}/interrupt`,
          { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
        );
      } catch {
        // The backend marks abandoned recordings interrupted after a timeout.
      }
      if (boardScreenActiveRef.current) {
        setRecordingError(`${error.message || 'Recording could not be finalized'} The captured portion was kept when possible.`);
      }
    } finally {
      recordingRef.current = null;
      recordingStartedAtRef.current = 0;
      if (boardScreenActiveRef.current) {
        setRecordingElapsed(0);
        setRecordingState('idle');
      }
      void refreshRecordings();
    }
  };

  const startRecording = async () => {
    if (recordingState !== 'idle' || !token) return;
    const sourceCanvas = canvasRef.current;
    if (!sourceCanvas || typeof sourceCanvas.captureStream !== 'function' || !window.MediaRecorder) {
      setRecordingError('This browser does not support canvas session recording. Try a current desktop version of Chrome, Edge, or Firefox.');
      return;
    }

    const supportedMimeType = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ].find((type) => window.MediaRecorder.isTypeSupported?.(type));
    const mimeType = supportedMimeType || (
      typeof window.MediaRecorder.isTypeSupported === 'function' ? null : 'video/webm'
    );
    if (!mimeType) {
      setRecordingError('This browser cannot record WebM video.');
      return;
    }

    setRecordingState('starting');
    setRecordingError('');
    setRecordingNotice('');
    recordingUploadErrorRef.current = null;
    recordingUploadQueueRef.current = Promise.resolve();
    recordingChunkIndexRef.current = 0;

    let serverRecordingId = null;
    try {
      const response = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(roomId)}/recordings`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ content_type: mimeType }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Unable to start recording');
      serverRecordingId = data.id;
      if (!boardScreenActiveRef.current) {
        await fetch(
          `${API_URL}/recordings/${encodeURIComponent(serverRecordingId)}/interrupt`,
          { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
        ).catch(() => {});
        return;
      }

      const captureCanvas = document.createElement('canvas');
      const captureContext = captureCanvas.getContext('2d');
      if (!captureContext) throw new Error('This browser could not prepare the recording canvas.');
      const gridCanvas = document.createElement('canvas');
      let gridPattern = null;
      let gridPatternKey = '';
      const paintCaptureFrame = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        if (captureCanvas.width !== canvas.width || captureCanvas.height !== canvas.height) {
          captureCanvas.width = canvas.width;
          captureCanvas.height = canvas.height;
        }
        const rect = canvas.getBoundingClientRect();
        const scaleX = rect.width ? captureCanvas.width / rect.width : 1;
        const scaleY = rect.height ? captureCanvas.height / rect.height : 1;
        const stage = canvas.closest('.bd-stage');
        const stageStyle = stage ? getComputedStyle(stage) : null;
        const canvasStyle = getComputedStyle(canvas);
        const boardPage = canvas.closest('.board-page');
        const boardStyle = boardPage ? getComputedStyle(boardPage) : canvasStyle;
        const paperColor = stageStyle?.backgroundColor
          || boardStyle.getPropertyValue('--board-canvas-bg').trim()
          || '#ffffff';

        captureContext.setTransform(1, 0, 0, 1, 0, 0);
        captureContext.globalAlpha = 1;
        captureContext.globalCompositeOperation = 'source-over';
        captureContext.clearRect(0, 0, captureCanvas.width, captureCanvas.height);
        captureContext.fillStyle = paperColor;
        captureContext.fillRect(0, 0, captureCanvas.width, captureCanvas.height);

        // The CSS dot grid is behind the transparent drawing bitmap, so paint
        // it into the compositor at CSS-unit spacing before adding the canvas.
        if (canvasStyle.backgroundImage !== 'none') {
          const gridSize = Number.parseFloat(
            canvasStyle.getPropertyValue('--board-canvas-grid-size'),
          ) || Number.parseFloat(canvasStyle.backgroundSize) || 24;
          const dotRadius = Number.parseFloat(
            canvasStyle.getPropertyValue('--board-canvas-dot-radius'),
          ) || 1;
          const dotColor = canvasStyle.getPropertyValue('--board-canvas-dot').trim()
            || 'rgba(23, 23, 26, 0.09)';
          const nextPatternKey = `${gridSize}|${dotRadius}|${dotColor}`;
          if (nextPatternKey !== gridPatternKey) {
            gridCanvas.width = Math.max(1, Math.ceil(gridSize));
            gridCanvas.height = Math.max(1, Math.ceil(gridSize));
            const gridContext = gridCanvas.getContext('2d');
            gridContext.clearRect(0, 0, gridCanvas.width, gridCanvas.height);
            gridContext.beginPath();
            gridContext.arc(gridSize / 2, gridSize / 2, dotRadius, 0, Math.PI * 2);
            gridContext.fillStyle = dotColor;
            gridContext.fill();
            gridPattern = captureContext.createPattern(gridCanvas, 'repeat');
            gridPatternKey = nextPatternKey;
          }
          captureContext.setTransform(scaleX, 0, 0, scaleY, 0, 0);
          captureContext.fillStyle = gridPattern || 'transparent';
          captureContext.fillRect(0, 0, rect.width, rect.height);
        }

        // This bitmap contains the diagram, labels, connectors, freehand
        // strokes and selection rendered with the current zoom and pan.
        captureContext.setTransform(1, 0, 0, 1, 0, 0);
        captureContext.drawImage(canvas, 0, 0, captureCanvas.width, captureCanvas.height);
        captureContext.setTransform(scaleX, 0, 0, scaleY, 0, 0);

        const paintCursor = (cursor, label, isLocal = false) => {
          if (!cursor || !Number.isFinite(Number(cursor.x)) || !Number.isFinite(Number(cursor.y))) return;
          const x = Number(cursor.x);
          const y = Number(cursor.y);
          const cursorColor = cursor.color || '#6366f1';
          captureContext.fillStyle = cursorColor;
          if (isLocal) {
            captureContext.beginPath();
            captureContext.arc(x, y, cursor.pressed ? 7 : 5, 0, Math.PI * 2);
            captureContext.fill();
          } else {
            captureContext.font = '18px sans-serif';
            captureContext.fillText('↖', x - 2, y + 13);
          }
          captureContext.font = '600 11px sans-serif';
          const textWidth = captureContext.measureText(label).width;
          captureContext.fillRect(x + 12, y + 15, textWidth + 14, 20);
          captureContext.fillStyle = '#ffffff';
          captureContext.fillText(label, x + 19, y + 29);
        };
        Object.values(cursorsRef.current).forEach((cursor) => paintCursor(cursor, cursor.username || 'Collaborator'));
        paintCursor(localPointerRef.current, user?.username || 'You', true);

        const editInput = editingInputRef.current;
        if (editInput && document.activeElement === editInput) {
          const inputRect = editInput.getBoundingClientRect();
          const left = inputRect.left - rect.left;
          const top = inputRect.top - rect.top;
          captureContext.fillStyle = getComputedStyle(editInput).backgroundColor || '#ffffff';
          captureContext.fillRect(left, top, inputRect.width, inputRect.height);
          captureContext.fillStyle = getComputedStyle(editInput).color || '#171717';
          captureContext.font = getComputedStyle(editInput).font || '14px sans-serif';
          captureContext.fillText(editInput.value, left + 8, top + inputRect.height / 2 + 5);
        }
        captureFrameRef.current = requestAnimationFrame(paintCaptureFrame);
      };

      paintCaptureFrame();
      const stream = captureCanvas.captureStream(30);
      recordingStreamRef.current = stream;
      const recorder = new window.MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 2_500_000,
      });
      recordingRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0) return;
        const chunkIndex = recordingChunkIndexRef.current;
        recordingChunkIndexRef.current += 1;
        recordingUploadQueueRef.current = recordingUploadQueueRef.current
          .then(() => {
            if (recordingUploadErrorRef.current) throw recordingUploadErrorRef.current;
            return uploadRecordingChunk(serverRecordingId, chunkIndex, event.data);
          })
          .catch((error) => {
            recordingUploadErrorRef.current = error;
            if (boardScreenActiveRef.current) {
              setRecordingError(`Recording upload stopped: ${error.message || 'network error'}`);
            }
            if (recorder.state !== 'inactive') recorder.stop();
          });
      };
      recorder.onerror = () => {
        recordingUploadErrorRef.current = new Error('The browser recording failed.');
        if (recorder.state !== 'inactive') recorder.stop();
      };
      recorder.onstop = () => { void finalizeRecording(serverRecordingId); };
      recorder.start(2000);
      recordingStartedAtRef.current = Date.now();
      setRecordingElapsed(0);
      setRecordingState('recording');
      setDockTab('recordings');
    } catch (error) {
      if (recordingStreamRef.current) {
        recordingStreamRef.current.getTracks().forEach((track) => track.stop());
        recordingStreamRef.current = null;
      }
      if (captureFrameRef.current !== null) {
        cancelAnimationFrame(captureFrameRef.current);
        captureFrameRef.current = null;
      }
      if (serverRecordingId) {
        fetch(
          `${API_URL}/recordings/${encodeURIComponent(serverRecordingId)}/interrupt`,
          { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
        ).catch(() => {});
      }
      recordingRef.current = null;
      if (boardScreenActiveRef.current) {
        setRecordingState('idle');
        setRecordingError(error.message || 'Unable to start recording');
        void refreshRecordings();
      }
    }
  };

  const stopRecording = () => {
    const recorder = recordingRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    setRecordingState('stopping');
    recorder.stop();
  };

  const playRecording = async (recording) => {
    setRecordingPlaybackLoading(true);
    setRecordingError('');
    try {
      const response = await fetch(
        `${API_URL}/recordings/${encodeURIComponent(recording.id)}/playback-url`,
        { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Unable to load this recording');
      setRecordingPlayback({ id: recording.id, title: recording.title, url: `${API_URL}${data.path}` });
    } catch (error) {
      setRecordingError(error.message || 'Unable to load this recording');
    } finally {
      setRecordingPlaybackLoading(false);
    }
  };

  const deleteRecording = async (recording) => {
    if (!window.confirm(`Delete recording “${recording.title}” permanently?`)) return;
    setRecordingDeleteId(recording.id);
    setRecordingError('');
    try {
      const response = await fetch(`${API_URL}/recordings/${encodeURIComponent(recording.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Unable to delete recording');
      setRecordings((previous) => previous.filter((item) => item.id !== recording.id));
      if (recordingPlayback?.id === recording.id) {
        setRecordingPlayback(null);
      }
      setRecordingNotice('Recording deleted.');
    } catch (error) {
      setRecordingError(error.message || 'Unable to delete recording');
    } finally {
      setRecordingDeleteId('');
    }
  };

  // ==========================================
  // BOARD UI HELPERS (theme, export, import)
  // ==========================================

  const toggleTheme = () => {
    setDarkMode((previous) => {
      const next = !previous;
      darkModeRef.current = next;
      try {
        localStorage.setItem('inkflow_theme', next ? 'dark' : 'light');
      } catch {
        /* storage unavailable: ignore */
      }
      return next;
    });
  };

  const downloadBlobFile = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const exportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Flatten onto the current board paper colour so exported PNGs match the theme.
    const output = document.createElement('canvas');
    output.width = canvas.width;
    output.height = canvas.height;

    const ctx = output.getContext('2d');
    ctx.fillStyle = darkMode ? '#111827' : '#ffffff';
    ctx.fillRect(0, 0, output.width, output.height);
    ctx.drawImage(canvas, 0, 0);

    output.toBlob((blob) => {
      if (blob) downloadBlobFile(blob, `inkflow-${roomId}.png`);
    }, 'image/png');
  };

  const exportJson = () => {
    const diagram = latestDiagramRef.current;
    if (!diagram) return;

    downloadBlobFile(
      new Blob([JSON.stringify(diagram, null, 2)], { type: 'application/json' }),
      `inkflow-${roomId}.json`
    );
  };

  const importJson = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !isConnected) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        const valid =
          data &&
          Array.isArray(data.nodes) &&
          Array.isArray(data.edges) &&
          data.nodes.length > 0 &&
          data.nodes.length <= 100 &&
          data.nodes.every(
            (node) =>
              node &&
              typeof node.id === 'string' &&
              Number.isFinite(node.x) &&
              Number.isFinite(node.y)
          );

        if (!valid) throw new Error('Invalid diagram');
        if (!commitDiagram(data)) return;

        selectedNodeRef.current = null;
        setSelectedNodeId(null);
        fitDiagram();
      } catch {
        alert('That file is not a valid InkFlow diagram JSON. Export one from the board menu to see the format.');
      }
    };
    reader.readAsText(file);
  };

  const toggleDock = (tab) => {
    setDockTab((current) => (current === tab ? null : tab));
    setPopover(null);
  };

  const runFromMenu = (action) => {
    setPopover(null);
    action();
  };

  // ==========================================
  // AUTHENTICATION CHECK
  // ==========================================

  if (!user || !user.id) {
    return (
      <div className="board-page board-center">
        <h2>Please log in to access InkFlow.</h2>
        <button onClick={onBack}>Go Back</button>
      </div>
    );
  }

  // ==========================================
  // INLINE NODE EDITOR POSITION
  // ==========================================

  const editingNodeData = editingNode
    ? latestDiagramRef.current?.nodes.find(
        (node) => node.id === editingNode.nodeId
      )
    : null;

  const editorViewport = viewportRef.current;

  const editorStyle = editingNodeData
    ? {
        position: 'absolute',
        left:
          editingNodeData.x * editorViewport.scale +
          editorViewport.offsetX,
        top:
          editingNodeData.y * editorViewport.scale +
          editorViewport.offsetY,
        width: NODE_WIDTH * editorViewport.scale,
        height: NODE_HEIGHT * editorViewport.scale,
        zIndex: 20,
        boxSizing: 'border-box',
        padding: '8px',
        border: '2px solid #6366f1',
        borderRadius: '8px',
        outline: 'none',
        background: '#ffffff',
        color: '#111827',
        textAlign: 'center',
        fontSize: `${Math.max(11, 14 * editorViewport.scale)}px`,
        fontFamily: 'Arial, sans-serif',
      }
    : {};

  // ==========================================
  // DERIVED VALUES FOR THE BOARD UI
  // ==========================================

  const isBadStatus = ['Connection error', 'Authentication required'].includes(connectionStatus);
  const statusClass = isConnected ? 'is-ok' : isBadStatus ? 'is-bad' : '';
  const saveLabel = isConnected
    ? (pendingDiagramUpdateRef.current ? 'Saving…' : 'Saved')
    : connectionStatus;

  const canDiagramUndo =
    isConnected &&
    diagramUndoStackRef.current.length > 0 &&
    !pendingDiagramUpdateRef.current &&
    !queuedDiagramUpdateRef.current;
  const canDiagramRedo =
    isConnected &&
    diagramRedoStackRef.current.length > 0 &&
    !pendingDiagramUpdateRef.current &&
    !queuedDiagramUpdateRef.current;

  const showEmptyHint = !hasDiagram && historyRef.current.length === 0;
  const visibleAvatars = collaborators.slice(0, 4);
  const extraAvatars = collaborators.length - visibleAvatars.length;
  const initialOf = (name) => (name || '?').trim().charAt(0);

  const dockTabs = [
    { id: 'ai', label: 'AI', icon: 'sparkles' },
    { id: 'code', label: 'Code', icon: 'code' },
    { id: 'chat', label: 'Chat', icon: 'chat', count: messages.length },
    { id: 'people', label: 'People', icon: 'users', count: collaborators.length },
    { id: 'history', label: 'History', icon: 'history' },
    { id: 'recordings', label: 'Recordings', icon: 'record' },
  ];

  // ==========================================
  // BOARD UI
  // ==========================================

  return (
    <div className={`board-page ${darkMode ? 'dark' : ''}`}>

      {popover && (
        <div className="bd-backdrop" onClick={() => setPopover(null)} />
      )}

      {/* ===== TOP BAR ===== */}

      <header className="bd-nav bd-panel">

        <div className="bd-nav-left">
          <button
            type="button"
            className="bd-icon-btn"
            onClick={onBack}
            aria-label="Back to home"
            title="Back to home"
          >
            <Icon name="back" />
          </button>

          <span className="bd-brand">
            <span className="bd-brand-mark">I</span>
            InkFlow
          </span>

          <input
            className="bd-board-name"
            value={boardName}
            onChange={(event) => handleBoardNameChange(event.target.value)}
            onBlur={(event) => flushBoardNameSave(event.currentTarget.value)}
            readOnly={roomRole !== 'owner'}
            aria-label="Board name"
            title={roomRole === 'owner' ? 'Rename board' : 'Only the room owner can rename this board'}
          />

          <span className={`bd-status ${statusClass}`} role="status">
            <span className="bd-status-dot" />
            <span className="bd-status-text">{saveLabel}</span>
          </span>
        </div>

        <div className="bd-nav-right">

          <span className="bd-room">
            <span>Room</span>
            <strong>{roomId}</strong>
            <button
              type="button"
              className="bd-icon-btn"
              onClick={copyRoomId}
              aria-label="Copy room ID"
              title="Copy room ID"
            >
              <Icon name="copy" />
            </button>
          </span>

          <div className="bd-avatars" aria-label={`${collaborators.length} online`}>
            {visibleAvatars.map((person) => (
              <span
                key={person.user_id}
                className="bd-avatar"
                style={{ backgroundColor: person.color || '#22c55e' }}
                title={person.username}
              >
                {initialOf(person.username)}
              </span>
            ))}
            {extraAvatars > 0 && (
              <span className="bd-avatar bd-avatar-more">+{extraAvatars}</span>
            )}
          </div>

          <button
            type="button"
            className="bd-text-btn is-primary"
            onClick={copyRoomId}
            title="Copy the Room ID to invite teammates"
          >
            <Icon name="share" />
            Share
          </button>

          <button
            type="button"
            className={`bd-record-control ${recordingState === 'recording' ? 'is-recording' : ''}`}
            onClick={recordingState === 'recording' ? stopRecording : startRecording}
            disabled={recordingState === 'starting' || recordingState === 'stopping'}
            aria-live="polite"
            title={recordingState === 'recording' ? 'Stop and save this session recording' : 'Record this board session'}
          >
            {recordingState === 'recording' ? (
              <><span className="bd-record-dot" /> {formatRecordingDuration(recordingElapsed)} · Stop</>
            ) : recordingState === 'starting' ? (
              'Starting…'
            ) : recordingState === 'stopping' ? (
              'Saving…'
            ) : (
              <><Icon name="record" /> Record</>
            )}
          </button>

          <button
            type="button"
            className="bd-icon-btn"
            onClick={toggleTheme}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            title={darkMode ? 'Light mode' : 'Dark mode'}
          >
            <Icon name={darkMode ? 'moon' : 'sun'} />
          </button>

          <div className="bd-popover">
            <button
              type="button"
              className="bd-avatar"
              style={{ backgroundColor: PARTICIPANT_COLOR, border: 0, cursor: 'pointer' }}
              onClick={() => setPopover(popover === 'profile' ? null : 'profile')}
              aria-label="Account menu"
              aria-expanded={popover === 'profile'}
            >
              {initialOf(user.username)}
            </button>

            {popover === 'profile' && (
              <div className="bd-menu from-right">
                <div className="bd-menu-head">
                  <strong>{user.username}</strong>
                  <span>{user.email}</span>
                </div>
                <button type="button" className="bd-menu-item" onClick={onBack}>
                  <Icon name="back" /> Back to home
                </button>
                {onLogout && (
                  <button type="button" className="bd-menu-item is-danger" onClick={onLogout}>
                    <Icon name="logout" /> Log out
                  </button>
                )}
              </div>
            )}
          </div>

        </div>
      </header>

      {/* ===== STAGE ===== */}

      <main className={`bd-stage ${showGrid ? 'has-grid' : ''}`}>

        <canvas
          ref={canvasRef}
          className={`drawing-canvas ${tool === 'select' ? 'is-select' : ''} ${tool === 'pan' ? 'is-pan' : ''}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={stopDrawing}
          onPointerCancel={stopDrawing}
          onPointerLeave={() => {
            localPointerRef.current = null;
            stopDrawing();
          }}
          onDoubleClick={handleNodeDoubleClick}
          onWheel={handleCanvasWheel}
        />

        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={importJson}
        />

        {showEmptyHint && (
          <div className="bd-empty-hint">
            <strong>A blank board.</strong>
            <span>Sketch with the pen, or open the AI tab and describe a diagram.</span>
          </div>
        )}

        {editingNode && editingNodeData && (
          <input
            ref={editingInputRef}
            type="text"
            value={editingNode.label}
            onChange={(event) => {
              setEditingNode((previous) => ({
                ...previous,
                label: event.target.value.slice(0, 120),
              }));
            }}
            onKeyDown={handleEditKeyDown}
            autoFocus
            maxLength={120}
            aria-label="Edit diagram node label"
            title="Enter to save · Escape to cancel"
            style={editorStyle}
          />
        )}

        <div className="cursor-layer">
          {Object.entries(cursors).map(([id, cursor]) => (
            <div
              key={id}
              className="remote-cursor"
              style={{ left: cursor.x, top: cursor.y }}
            >
              <span className="cursor-arrow" style={{ color: cursor.color || '#171717' }}>↖</span>
              <span className="cursor-label" style={{ backgroundColor: cursor.color || '#171717' }}>
                {cursor.username}
              </span>
            </div>
          ))}
        </div>

        {/* ----- Left menu ----- */}

        <div className="bd-menu-anchor bd-popover">
          <button
            type="button"
            className="bd-icon-btn bd-panel"
            onClick={() => setPopover(popover === 'menu' ? null : 'menu')}
            aria-label="Board menu"
            aria-expanded={popover === 'menu'}
          >
            <Icon name="menu" />
          </button>

          {popover === 'menu' && (
            <div className="bd-menu from-left">
              <button
                type="button"
                className="bd-menu-item"
                onClick={() => runFromMenu(() => importInputRef.current?.click())}
                disabled={!isConnected}
              >
                <Icon name="upload" /> Import diagram (JSON)
              </button>
              <button type="button" className="bd-menu-item" onClick={() => runFromMenu(exportPng)}>
                <Icon name="image" /> Export as PNG
              </button>
              <button
                type="button"
                className="bd-menu-item"
                onClick={() => runFromMenu(exportJson)}
                disabled={!hasDiagram}
              >
                <Icon name="json" /> Export diagram as JSON
              </button>
              <div className="bd-menu-rule" />
              <button
                type="button"
                className="bd-menu-item"
                onClick={() => runFromMenu(() => setShowGrid((previous) => !previous))}
              >
                <Icon name="grid" /> {showGrid ? 'Hide grid' : 'Show grid'}
              </button>
              <button type="button" className="bd-menu-item" onClick={toggleTheme}>
                <Icon name={darkMode ? 'sun' : 'moon'} /> {darkMode ? 'Light interface' : 'Dark interface'}
              </button>
              <button
                type="button"
                className="bd-menu-item"
                onClick={() => runFromMenu(addTestDiagram)}
                disabled={!isConnected}
              >
                <Icon name="flask" /> Insert sample diagram
              </button>
              <div className="bd-menu-rule" />
              <button type="button" className="bd-menu-item" onClick={onBack}>
                <Icon name="plus" /> Create or join another board
              </button>
              <button type="button" className="bd-menu-item" onClick={() => setPopover('shortcuts')}>
                <Icon name="help" /> Help &amp; shortcuts
              </button>
              <div className="bd-menu-rule" />
              <button
                type="button"
                className="bd-menu-item is-danger"
                onClick={() => runFromMenu(clearBoard)}
                disabled={!isConnected}
              >
                <Icon name="trash" /> Clear board for everyone
              </button>
            </div>
          )}

          {popover === 'shortcuts' && (
            <div className="bd-menu from-left">
              <div className="bd-menu-head"><strong>Keyboard shortcuts</strong></div>
              <div className="bd-shortcut-row">Undo <span className="bd-kbd">Ctrl / ⌘ + Z</span></div>
              <div className="bd-shortcut-row">Redo <span className="bd-kbd">Ctrl / ⌘ + Y</span></div>
              <div className="bd-shortcut-row">Edit node text <span className="bd-kbd">Double-click</span></div>
              <div className="bd-shortcut-row">Save node text <span className="bd-kbd">Enter</span></div>
              <div className="bd-shortcut-row">Cancel editing <span className="bd-kbd">Esc</span></div>
              <div className="bd-shortcut-row">Zoom <span className="bd-kbd">Mouse wheel</span></div>
            </div>
          )}
        </div>

        {/* ----- Shape rail (visible, coming soon) ----- */}

        <div className="bd-rail bd-panel" role="toolbar" aria-label="Shape tools (coming soon)">
          {FUTURE_TOOLS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="bd-icon-btn"
              disabled
              title={`${item.label} — coming soon`}
              aria-label={`${item.label} (coming soon)`}
            >
              <Icon name={item.id} />
            </button>
          ))}
          <div className="bd-soon-note">Soon</div>
        </div>

        {/* ----- Center tool palette ----- */}

        <div className="bd-tools bd-panel" role="toolbar" aria-label="Drawing tools">

          <button
            type="button"
            className={`bd-icon-btn ${tool === 'select' ? 'is-active' : ''}`}
            onClick={() => setTool('select')}
            disabled={!hasDiagram}
            title="Select, move and edit diagram nodes"
            aria-label="Select tool"
          >
            <Icon name="select" />
          </button>

          <button
            type="button"
            className={`bd-icon-btn ${tool === 'pan' ? 'is-active' : ''}`}
            onClick={() => setTool(tool === 'pan' ? 'pen' : 'pan')}
            disabled={!hasDiagram}
            title="Pan the diagram"
            aria-label="Pan tool"
          >
            <Icon name="hand" />
          </button>

          <button
            type="button"
            className={`bd-icon-btn ${tool === 'pen' ? 'is-active' : ''}`}
            onClick={() => setTool('pen')}
            title="Pen"
            aria-label="Pen tool"
          >
            <Icon name="pen" />
          </button>

          <button
            type="button"
            className={`bd-icon-btn ${tool === 'eraser' ? 'is-active' : ''}`}
            onClick={() => setTool('eraser')}
            title="Eraser"
            aria-label="Eraser tool"
          >
            <Icon name="eraser" />
          </button>

          <span className="bd-sep" />

          <input
            type="color"
            className="bd-color"
            value={color}
            onChange={(event) => {
              setColor(event.target.value);
              setTool('pen');
            }}
            aria-label="Stroke color"
            title="Stroke color"
          />

          <label className="bd-size">
            <input
              type="range"
              min="1"
              max="20"
              value={brushSize}
              onChange={(event) => setBrushSize(Number(event.target.value))}
              aria-label="Brush size"
            />
            {brushSize}px
          </label>

          <span className="bd-sep" />

          <select
            className="bd-select"
            value={newNodeType}
            onChange={(event) => setNewNodeType(event.target.value)}
            disabled={!isConnected || !hasDiagram}
            aria-label="Node type"
          >
            {NODE_TYPES.map((nodeType) => (
              <option key={nodeType.value} value={nodeType.value}>
                {nodeType.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="bd-icon-btn"
            onClick={addNode}
            disabled={!isConnected || !hasDiagram}
            title="Add node to the diagram"
            aria-label="Add node"
          >
            <Icon name="plus" />
          </button>

          <button
            type="button"
            className="bd-icon-btn"
            onClick={deleteSelectedNode}
            disabled={!isConnected || !selectedNodeId}
            title="Delete selected node"
            aria-label="Delete selected node"
          >
            <Icon name="trash" />
          </button>

        </div>

        {/* ----- Right dock ----- */}

        <aside className="bd-dock">

          <div className="bd-dock-tabs bd-panel" role="tablist">
            {dockTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={dockTab === item.id}
                className={`bd-dock-tab ${dockTab === item.id ? 'is-active' : ''}`}
                onClick={() => toggleDock(item.id)}
              >
                <Icon name={item.icon} />
                {item.label}
                {item.count > 0 && <span className="bd-badge">{item.count}</span>}
              </button>
            ))}
          </div>

          {/* AI assistant */}
          {dockTab === 'ai' && (
            <section className="bd-dock-body bd-panel">
              <div className="bd-dock-head">
                <div>
                  <h3>AI assistant</h3>
                  <p>Describe a diagram and it appears on the board.</p>
                </div>
                <button type="button" className="bd-icon-btn" onClick={() => setDockTab(null)} aria-label="Close panel">
                  <Icon name="close" />
                </button>
              </div>

              <form className="bd-dock-scroll" onSubmit={generateDiagram}>
                <div className="bd-field">
                  <label htmlFor="bd-ai-prompt">Your prompt</label>
                  <textarea
                    id="bd-ai-prompt"
                    className="bd-textarea"
                    value={diagramPrompt}
                    onChange={(event) => setDiagramPrompt(event.target.value)}
                    placeholder="e.g. Create a login flowchart"
                    maxLength={1000}
                    disabled={!isConnected || isGenerating}
                  />
                </div>

                <div className="bd-hint-chips">
                  {AI_EXAMPLES.map((example) => (
                    <button
                      key={example}
                      type="button"
                      className="bd-chip"
                      onClick={() => setDiagramPrompt(example)}
                      disabled={!isConnected || isGenerating}
                    >
                      {example}
                    </button>
                  ))}
                </div>

                {aiError && <p className="bd-alert" role="alert">{aiError}</p>}

                {isGenerating && (
                  <div className="bd-loading">
                    <span className="bd-spinner" /> Generating your diagram…
                  </div>
                )}

                <div className="bd-usage">
                  <strong>AI usage</strong>

                  <div className="bd-usage-row">
                    <span>Credits left</span>
                    <strong>
                      {aiCreditsLoading && !aiCredits
                        ? 'Loading…'
                        : aiCredits
                          ? `${aiCredits.credits_remaining} / ${aiCredits.monthly_allowance}`
                          : 'Unavailable'}
                    </strong>
                  </div>

                  <div
                    role="progressbar"
                    aria-label="Monthly AI credits remaining"
                    aria-valuemin={0}
                    aria-valuemax={aiCredits?.monthly_allowance || 50}
                    aria-valuenow={aiCredits?.credits_remaining || 0}
                    style={{
                      height: '7px',
                      margin: '10px 0 12px',
                      overflow: 'hidden',
                      borderRadius: '999px',
                      background: 'var(--bd-border, #e5e7eb)',
                    }}
                  >
                    <span
                      style={{
                        display: 'block',
                        height: '100%',
                        borderRadius: '999px',
                        background: 'var(--bd-accent, #6366f1)',
                        transition: 'width 180ms ease',
                        width: aiCredits && aiCredits.monthly_allowance > 0
                          ? `${Math.max(0, Math.min(100, (aiCredits.credits_remaining / aiCredits.monthly_allowance) * 100))}%`
                          : '0%',
                      }}
                    />
                  </div>

                  <div className="bd-usage-row">
                    <span>Monthly allowance</span>
                    <strong>{aiCredits ? aiCredits.monthly_allowance : '—'}</strong>
                  </div>

                  <div className="bd-usage-row">
                    <span>Resets on</span>
                    <strong>
                      {aiCredits?.resets_at
                        ? new Date(aiCredits.resets_at).toLocaleDateString(undefined, {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                            timeZone: 'UTC',
                          })
                        : '—'}
                    </strong>
                  </div>

                  {aiCreditsError && (
                    <p className="bd-alert" role="alert">
                      {aiCreditsError}
                    </p>
                  )}

                  <p className="bd-note">
                    Shared monthly credits for AI diagram generation and Diagram-to-Code.
                  </p>
                </div>

                <button
                  type="submit"
                  className="bd-text-btn is-primary"
                  disabled={
                    !isConnected ||
                    isGenerating ||
                    !diagramPrompt.trim() ||
                    (aiCredits !== null && aiCredits.credits_remaining <= 0)
                  }
                >
                  <Icon name="sparkles" />
                  {isGenerating ? 'Generating…' : 'Generate diagram'}
                </button>

                <p className="bd-note">
                  Generating a new diagram replaces the current one. Use Undo if you want it back.
                </p>
              </form>
            </section>
          )}

          {/* Code generator */}
          {dockTab === 'code' && (
            <section className="bd-dock-body bd-panel">
              <div className="bd-dock-head">
                <div>
                  <h3>Diagram to code</h3>
                  <p>Turn the current diagram into source code.</p>
                </div>
                <button type="button" className="bd-icon-btn" onClick={() => setDockTab(null)} aria-label="Close panel">
                  <Icon name="close" />
                </button>
              </div>

              <div className="bd-dock-scroll">
                <div className="bd-field">
                  <label htmlFor="bd-code-lang">Language</label>
                  <select
                    id="bd-code-lang"
                    className="bd-select"
                    value={codeLanguage}
                    onChange={handleCodeLanguageChange}
                    disabled={isGeneratingCode}
                  >
                    <option value="java">Java</option>
                    <option value="python">Python</option>
                  </select>
                </div>

                <button
                  type="button"
                  className="bd-text-btn is-primary"
                  onClick={generateCode}
                  disabled={
                    !isConnected ||
                    !hasDiagram ||
                    isGeneratingCode ||
                    (aiCredits !== null && aiCredits.credits_remaining <= 0)
                  }
                >
                  <Icon name="code" />
                  {isGeneratingCode ? 'Generating code…' : 'Generate code'}
                </button>

                {!hasDiagram && (
                  <p className="bd-note">Add or generate a diagram first, then come back here.</p>
                )}

                {codeError && <p className="bd-alert" role="alert">{codeError}</p>}

                {isGeneratingCode && (
                  <div className="bd-loading">
                    <span className="bd-spinner" />
                    Converting your diagram to {codeLanguage === 'java' ? 'Java' : 'Python'}…
                  </div>
                )}

                {generatedCode && (
                  <>
                    <div className="bd-code-file">
                      <strong>{generatedCode.filename}</strong>
                      <div className="bd-code-actions">
                        <button type="button" className="bd-text-btn" onClick={copyGeneratedCode}>
                          <Icon name="copy" /> Copy
                        </button>
                        <button type="button" className="bd-text-btn" onClick={downloadGeneratedCode}>
                          <Icon name="download" /> Download
                        </button>
                      </div>
                    </div>

                    <pre className="bd-code"><code>{generatedCode.code}</code></pre>

                    {generatedCode.explanation && (
                      <div className="bd-explain">
                        <strong>How this code works</strong>
                        <p>{generatedCode.explanation}</p>
                      </div>
                    )}

                    <p className="bd-note">
                      Review and test generated code before using it.
                    </p>
                  </>
                )}
              </div>
            </section>
          )}

          {/* Chat */}
          {dockTab === 'chat' && (
            <section className="bd-dock-body bd-panel">
              <div className="bd-dock-head">
                <div>
                  <h3>Room chat</h3>
                  <p>Talk with everyone on this board.</p>
                </div>
                <button type="button" className="bd-icon-btn" onClick={() => setDockTab(null)} aria-label="Close panel">
                  <Icon name="close" />
                </button>
              </div>

              <div className="bd-chat-list">
                {messages.length === 0 ? (
                  <p className="bd-chat-empty">No messages yet. Say hello to your team.</p>
                ) : (
                  messages.map((msg, index) => {
                    const own = String(msg.user_id) === userId;
                    return (
                      <div key={msg.id || index} className={`bd-msg ${own ? 'is-own' : ''}`}>
                        <span className="bd-msg-name">{own ? 'You' : msg.username}</span>
                        <span className="bd-msg-bubble">{msg.message}</span>
                      </div>
                    );
                  })
                )}
              </div>

              <form className="bd-chat-form" onSubmit={sendChatMessage}>
                <input
                  className="bd-input"
                  type="text"
                  value={chatInput}
                  onChange={(event) => setChatInput(event.target.value)}
                  placeholder="Write a message…"
                  maxLength={2000}
                  disabled={!isConnected}
                  aria-label="Chat message"
                />
                <button
                  type="submit"
                  className="bd-icon-btn is-active"
                  disabled={!isConnected || !chatInput.trim()}
                  aria-label="Send message"
                >
                  <Icon name="send" />
                </button>
              </form>
            </section>
          )}

          {/* People */}
          {dockTab === 'people' && (
            <section className="bd-dock-body bd-panel">
              <div className="bd-dock-head">
                <div>
                  <h3>People</h3>
                  <p>{collaborators.length} online in this room</p>
                </div>
                <button type="button" className="bd-icon-btn" onClick={() => setDockTab(null)} aria-label="Close panel">
                  <Icon name="close" />
                </button>
              </div>

              <div className="bd-dock-scroll">
                {collaborators.length === 0 && (
                  <p className="bd-note">Waiting for others. Share the Room ID to invite them.</p>
                )}

                {collaborators.map((person) => (
                  <div className="bd-person" key={person.user_id}>
                    <span
                      className="bd-avatar"
                      style={{ backgroundColor: person.color || '#22c55e' }}
                    >
                      {initialOf(person.username)}
                    </span>
                    <span>{person.username}</span>
                    {String(person.user_id) === userId && <span className="bd-person-you">You</span>}
                    <span className="bd-online" title="Online" />
                  </div>
                ))}

                <button type="button" className="bd-text-btn" onClick={copyRoomId}>
                  <Icon name="share" /> Copy Room ID to invite
                </button>
              </div>
            </section>
          )}

          {/* History */}
          {dockTab === 'history' && (
            <section className="bd-dock-body bd-panel">
              <div className="bd-dock-head">
                <div>
                  <h3>History</h3>
                  <p>Your changes in this session.</p>
                </div>
                <button type="button" className="bd-icon-btn" onClick={() => setDockTab(null)} aria-label="Close panel">
                  <Icon name="close" />
                </button>
              </div>

              <div className="bd-dock-scroll">
                <div className="bd-history-stats">
                  <div className="bd-stat">
                    <strong>{diagramUndoStackRef.current.length}</strong>
                    <span>Diagram edits to undo</span>
                  </div>
                  <div className="bd-stat">
                    <strong>{diagramRedoStackRef.current.length}</strong>
                    <span>Diagram edits to redo</span>
                  </div>
                  <div className="bd-stat">
                    <strong>{freehandUndoStackRef.current.length}</strong>
                    <span>Strokes to undo</span>
                  </div>
                  <div className="bd-stat">
                    <strong>{freehandRedoStackRef.current.length}</strong>
                    <span>Strokes to redo</span>
                  </div>
                </div>

                <div className="bd-history-actions">
                  <button type="button" className="bd-text-btn" onClick={undoDiagram} disabled={!canDiagramUndo}>
                    <Icon name="undo" /> Undo edit
                  </button>
                  <button type="button" className="bd-text-btn" onClick={redoDiagram} disabled={!canDiagramRedo}>
                    <Icon name="redo" /> Redo edit
                  </button>
                </div>

                <p className="bd-note">
                  Your board is saved automatically and restored when you reconnect.
                  Browsing and restoring older saved versions is coming later.
                </p>
              </div>
            </section>
          )}

          {/* Session recordings are saved video files, separate from drawing history. */}
          {dockTab === 'recordings' && (
            <section className="bd-dock-body bd-panel">
              <div className="bd-dock-head">
                <div>
                  <h3>Recordings</h3>
                  <p>Video captures of board sessions.</p>
                </div>
                <button type="button" className="bd-icon-btn" onClick={() => setDockTab(null)} aria-label="Close panel">
                  <Icon name="close" />
                </button>
              </div>

              <div className="bd-dock-scroll bd-recordings-scroll">
                <p className="bd-note">Session video is separate from the editable drawing history. It captures the board canvas and participant cursors.</p>
                {recordingError && <p className="bd-alert" role="alert">{recordingError}</p>}
                {recordingNotice && <p className="bd-recording-notice" role="status">{recordingNotice}</p>}

                {recordingState === 'idle' ? (
                  <button type="button" className="bd-text-btn is-primary" onClick={startRecording}>
                    <Icon name="record" /> Start recording
                  </button>
                ) : recordingState === 'recording' ? (
                  <button type="button" className="bd-text-btn is-danger" onClick={stopRecording}>
                    <span className="bd-record-dot" /> Stop and save · {formatRecordingDuration(recordingElapsed)}
                  </button>
                ) : (
                  <p className="bd-note">{recordingState === 'starting' ? 'Preparing canvas recording…' : 'Finalizing and saving the recording…'}</p>
                )}

                {recordingPlayback && (
                  <div className="bd-recording-player">
                    <div className="bd-recording-player-head">
                      <strong>{recordingPlayback.title}</strong>
                      <button
                        type="button"
                        className="bd-icon-btn"
                        onClick={() => setRecordingPlayback(null)}
                        aria-label="Close recording player"
                      >
                        <Icon name="close" />
                      </button>
                    </div>
                    <video className="bd-recording-video" src={recordingPlayback.url} controls autoPlay />
                  </div>
                )}

                <div className="bd-recording-list-head">
                  <strong>Saved sessions</strong>
                  <button type="button" className="bd-recording-refresh" onClick={refreshRecordings} disabled={recordingsLoading}>
                    {recordingsLoading ? 'Loading…' : 'Refresh'}
                  </button>
                </div>
                {recordingsLoading && <p className="bd-note">Loading saved recordings…</p>}
                {!recordingsLoading && recordings.length === 0 && (
                  <p className="bd-note">No session recordings yet.</p>
                )}
                {recordings.map((recording) => {
                  const canDelete = String(recording.user_id) === userId || roomRole === 'owner';
                  const canReplay = ['ready', 'interrupted'].includes(recording.status) && recording.chunk_count > 0;
                  return (
                    <div className="bd-recording-item" key={recording.id}>
                      <div className="bd-recording-copy">
                        <strong>{recording.title}</strong>
                        <span>{recording.username} · {recording.started_at?.replace('T', ' ').slice(0, 16)}</span>
                        <span className={`bd-recording-status is-${recording.status}`}>
                          {recording.status === 'ready' ? 'Saved' : recording.status === 'interrupted' ? 'Partial recording' : recording.status === 'recording' ? 'Recording in progress' : 'Failed'}
                        </span>
                      </div>
                      <div className="bd-recording-actions">
                        {canReplay && (
                          <button type="button" className="bd-icon-btn" onClick={() => playRecording(recording)} disabled={recordingPlaybackLoading} aria-label={`Replay ${recording.title}`} title="Replay recording">
                            <Icon name="play" />
                          </button>
                        )}
                        {canDelete && (
                          <button type="button" className="bd-icon-btn is-danger" onClick={() => deleteRecording(recording)} disabled={recordingDeleteId === recording.id} aria-label={`Delete ${recording.title}`} title="Delete recording">
                            <Icon name="trash" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

        </aside>

        {/* ----- Bottom left: zoom ----- */}

        <div className="bd-zoom bd-panel">
          <button type="button" className="bd-icon-btn" onClick={() => changeZoom(-0.1)} disabled={!hasDiagram} aria-label="Zoom out" title="Zoom out">
            <Icon name="minus" />
          </button>
          <span className="bd-zoom-value">{zoom}%</span>
          <button type="button" className="bd-icon-btn" onClick={() => changeZoom(0.1)} disabled={!hasDiagram} aria-label="Zoom in" title="Zoom in">
            <Icon name="plus" />
          </button>
          <button type="button" className="bd-icon-btn" onClick={fitDiagram} disabled={!hasDiagram} aria-label="Fit to screen" title="Fit to screen">
            <Icon name="fit" />
          </button>
        </div>

        {/* ----- Bottom center: history + export ----- */}

        <div className="bd-actions bd-panel">
          <button type="button" className="bd-action" onClick={undoDiagram} disabled={!canDiagramUndo} title="Undo your last diagram edit">
            <Icon name="undo" /> Undo
          </button>
          <button type="button" className="bd-action" onClick={redoDiagram} disabled={!canDiagramRedo} title="Redo your last undone diagram edit">
            <Icon name="redo" /> Redo
          </button>

          <span className="bd-sep" />

          <button
            type="button"
            className="bd-action"
            onClick={undoFreehand}
            disabled={!isConnected || freehandUndoStackRef.current.length === 0 || drawingRef.current}
            title="Undo your last stroke"
          >
            <Icon name="undo" /> <small>Stroke</small>
          </button>
          <button
            type="button"
            className="bd-action"
            onClick={redoFreehand}
            disabled={!isConnected || freehandRedoStackRef.current.length === 0 || drawingRef.current}
            title="Redo your last undone stroke"
          >
            <Icon name="redo" /> <small>Stroke</small>
          </button>

          <span className="bd-sep" />

          <button type="button" className="bd-action" onClick={exportPng} title="Download the board as an image">
            <Icon name="download" /> PNG
          </button>
          <button type="button" className="bd-action" onClick={exportJson} disabled={!hasDiagram} title="Download the diagram data">
            <Icon name="json" /> JSON
          </button>
        </div>

        {/* ----- Bottom right: shortcuts ----- */}

        <div className="bd-help bd-popover">
          <button
            type="button"
            className="bd-icon-btn bd-panel"
            onClick={() => setPopover(popover === 'shortcuts' ? null : 'shortcuts')}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts"
          >
            <Icon name="keyboard" />
          </button>
        </div>

      </main>
    </div>
  );
}

/* =====================================================================
   APP: landing hero, sign in / create account, home, create room,
   join room. Renders <BoardScreen /> once a room is opened.
===================================================================== */

/* Small inline icons used by the landing page */
const iconProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
};

const ArrowIcon = () => (
  <svg {...iconProps}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

const SunIcon = () => (
  <svg {...iconProps} width={20} height={20}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);

const MoonIcon = () => (
  <svg {...iconProps} width={20} height={20}>
    <path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z" />
  </svg>
);

function App() {

  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('inkflow_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [screen, setScreen] = useState('auth');
  const [authMode, setAuthMode] = useState('login');

  const [roomId, setRoomId] = useState('');
  const [inputRoom, setInputRoom] = useState('');

  const [loading, setLoading] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [user, setUser] = useState(null);

  const [authData, setAuthData] = useState({
    username: '',
    email: '',
    password: ''
  });

  // Landing-page form feedback (replaces alert() on the sign-in card only)
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authNotice, setAuthNotice] = useState('');

  const getToken = () => sessionStorage.getItem('inkflow_token');
  if (import.meta.env.DEV) {
    console.debug("APP SCREEN STATE:", screen, { roomId, userId: user?.id });
  }

  // ========================================
  // THEME PERSISTENCE
  // ========================================

  useEffect(() => {
    try {
      localStorage.setItem('inkflow_theme', darkMode ? 'dark' : 'light');
    } catch {
      /* storage unavailable: ignore */
    }
  }, [darkMode]);

  // ========================================
  // SESSION VALIDATION
  // ========================================

  useEffect(() => {
    // React StrictMode runs mount effects more than once in development.
    // Ignore results from an effect instance that has already been cleaned up,
    // so an older session check cannot send the user back to Home after joining.
    let cancelled = false;

    const verifySession = async () => {
      const token = getToken();

      if (!token) {
        if (!cancelled) setCheckingAuth(false);
        return;
      }

      try {
        const response = await fetch(`${API_URL}/auth/me`, {
          headers: {
            Authorization: `Bearer ${token}`
          }
        });

        if (!response.ok) {
          throw new Error('Session expired');
        }

        const data = await response.json();

        if (cancelled) return;

        setUser(data);
        setScreen('home');
      } catch {
        if (cancelled) return;

        sessionStorage.removeItem('inkflow_token');
        setUser(null);
        setScreen('auth');
      } finally {
        if (!cancelled) setCheckingAuth(false);
      }
    };

    verifySession();

    return () => {
      cancelled = true;
    };
  }, []);

  // ========================================
  // AUTHENTICATION
  // ========================================

  const handleAuthChange = (e) => {
    const { name, value } = e.target;

    setAuthData(previous => ({
      ...previous,
      [name]: value
    }));
  };

  const switchAuthMode = (mode) => {
    if (mode === authMode) return;

    setAuthMode(mode);
    setAuthError('');
    setAuthNotice('');
    setShowPassword(false);

    setAuthData({
      username: '',
      email: authData.email,
      password: ''
    });
  };

  const handleAuth = async (e) => {
    e.preventDefault();

    setAuthError('');
    setAuthNotice('');

    try {
      setLoading(true);

      const endpoint = authMode === 'login'
        ? '/auth/login'
        : '/auth/register';

      const payload = authMode === 'login'
        ? {
            email: authData.email,
            password: authData.password
          }
        : {
            username: authData.username,
            email: authData.email,
            password: authData.password
          };

      const response = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || 'Authentication failed');
      }

      if (authMode === 'register') {
        setAuthMode('login');
        setShowPassword(false);
        setAuthNotice('Account created. Please sign in.');

        setAuthData({
          username: '',
          email: authData.email,
          password: ''
        });

        return;
      }

      sessionStorage.setItem('inkflow_token', data.access_token);

      setUser(data.user);

      setAuthData({
        username: '',
        email: '',
        password: ''
      });

      setScreen('home');

    } catch (error) {
      setAuthError(error.message || 'Unable to connect to InkFlow');
    } finally {
      setLoading(false);
    }
  };

  // ========================================
  // LOGOUT
  // ========================================

  const logout = () => {
    sessionStorage.removeItem('inkflow_token');

    setUser(null);
    setRoomId('');
    setInputRoom('');
    setScreen('auth');
    setAuthMode('login');
    setAuthError('');
    setAuthNotice('');
  };

  // ========================================
  // CREATE BOARD
  // ========================================

  const createBoard = async () => {
    const token = getToken();

    if (!token || !user) {
      alert('Please log in first.');
      logout();
      return;
    }

    try {
      setLoading(true);

      const response = await fetch(`${API_URL}/rooms`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`
        }
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || 'Unable to create room');
      }

      setRoomId(data.room_id);
      setScreen('create');

    } catch (error) {
      alert(error.message || 'Backend connection failed');
    } finally {
      setLoading(false);
    }
  };

  // ========================================
  // JOIN BOARD
  // ========================================

  const joinBoard = async () => {
    const id = inputRoom.trim().toUpperCase();
    const token = getToken();

    if (!id) {
      alert('Please enter a Room ID');
      return;
    }

    if (!token || !user) {
      alert('Please log in first.');
      logout();
      return;
    }

    try {
      setLoading(true);

      const response = await fetch(
        `${API_URL}/rooms/join?room_id=${encodeURIComponent(id)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || 'Unable to join room');
      }

      setRoomId(data.room_id);
      setScreen('board');

    } catch (error) {
      alert(error.message || 'Backend connection failed');
    } finally {
      setLoading(false);
    }
  };

  // ========================================
  // ROOM UTILITIES
  // ========================================

  const copyRoomId = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      alert('Room ID copied!');
    } catch {
      alert('Unable to copy. Please copy the ID manually.');
    }
  };

  // ========================================
  // LANDING PAGE NAVIGATION
  // ========================================

  const focusSignIn = () => {
    document.getElementById('signin-card')?.scrollIntoView({
      behavior: 'smooth',
      block: 'center'
    });

    document.getElementById('email')?.focus({
      preventScroll: true
    });
  };

  const openRegister = () => {
    switchAuthMode('register');
    focusSignIn();
  };

  // ========================================
  // LOADING SCREEN
  // ========================================

  if (checkingAuth) {
    return (
      <div className={`app loading-screen ${darkMode ? 'dark' : ''}`}>
        <div className="loading-mark">I</div>
        <p>Preparing your workspace...</p>
      </div>
    );
  }

  // ========================================
  // WHITEBOARD
  // ========================================

  if (screen === 'board') {
    if (!user || !user.id || !roomId) {
      return (
        <div className={`app ${darkMode ? 'dark' : ''}`}>
          <div className="hero-container">
            <div className="room-card">
              <h2>Unable to open board</h2>
              <p>Please log in and try again.</p>

              <button
                className="primary-btn"
                onClick={() => setScreen(user ? 'home' : 'auth')}
              >
                Go back
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <BoardScreen
        roomId={roomId}
        user={user}
        onBack={() => setScreen('home')}
        onLogout={logout}
      />
    );
  }

  // ========================================
  // MAIN APPLICATION
  // ========================================

  return (
    <div className={`app ${darkMode ? 'dark' : ''}`}>

      {/* ==================================
          NAVIGATION
      ================================== */}

      <nav className="navbar">

        <button
          className="brand"
          onClick={() => setScreen(user ? 'home' : 'auth')}
          aria-label="InkFlow home"
        >
          <span className="brand-mark">I</span>
          <span>InkFlow</span>
        </button>

        {screen === 'auth' && (
          <div className="nav-center">
            <a href="#features">Features</a>
            <a href="#preview">How it works</a>
          </div>
        )}

        <div className="nav-actions">

          {user && (
            <span className="nav-user">
              Hi, {user.username}
            </span>
          )}

          <button
            className="theme-toggle"
            onClick={() => setDarkMode(!darkMode)}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {darkMode ? <MoonIcon /> : <SunIcon />}
          </button>

          {user ? (
            <button
              className="nav-signin"
              onClick={logout}
            >
              Logout
            </button>
          ) : (
            <button
              className="nav-signin"
              onClick={openRegister}
            >
              Get started
            </button>
          )}

        </div>
      </nav>

      {/* ==================================
          PUBLIC LANDING PAGE
      ================================== */}

      {screen === 'auth' && (
        <main className="landing-main">

          {/* HERO + SIGN IN */}

          <section className="landing-hero">

            <div className="hero-left">

              <span className="eyebrow-pill">
                <span className="pill-dot" />
                AI-powered collaborative whiteboard
              </span>

              <h1 className="landing-title">
                Think. Draw.
                <br />
                <span className="title-muted">Collaborate.</span>
              </h1>

              <p className="landing-description">
                Sketch ideas, turn a sentence into a flowchart with AI,
                and work on the same canvas as your team in real time.
              </p>

              <div className="hero-buttons">
                <button
                  type="button"
                  className="primary-btn hero-primary"
                  onClick={openRegister}
                >
                  Create account <ArrowIcon />
                </button>

                <a className="secondary-btn hero-secondary" href="#preview">
                  See how it works
                </a>
              </div>

              <div className="hero-proof">
                <AvatarStack />
                <span>Create a board and invite your team with a Room ID.</span>
              </div>

            </div>

            {/* SIGN IN / REGISTER CARD */}

            <aside className="auth-card" id="signin-card">

              <div className="auth-tabs">
                <button
                  type="button"
                  className={`auth-tab ${authMode === 'login' ? 'is-active' : ''}`}
                  aria-pressed={authMode === 'login'}
                  onClick={() => switchAuthMode('login')}
                  disabled={loading}
                >
                  Sign in
                </button>

                <button
                  type="button"
                  className={`auth-tab ${authMode === 'register' ? 'is-active' : ''}`}
                  aria-pressed={authMode === 'register'}
                  onClick={() => switchAuthMode('register')}
                  disabled={loading}
                >
                  Create account
                </button>
              </div>

              <div>
                <h2 className="auth-title">
                  {authMode === 'login'
                    ? 'Welcome back'
                    : 'Create your account'}
                </h2>

                <p className="auth-sub">
                  {authMode === 'login'
                    ? 'Sign in to continue collaborating.'
                    : 'Join your team and bring ideas to life.'}
                </p>
              </div>

              <form
                onSubmit={handleAuth}
                className="auth-form"
              >

                {authMode === 'register' && (
                  <label className="auth-field">
                    <span>Username</span>

                    <input
                      type="text"
                      name="username"
                      placeholder="Your name"
                      value={authData.username}
                      onChange={handleAuthChange}
                      maxLength={100}
                      required
                      disabled={loading}
                      autoComplete="username"
                    />
                  </label>
                )}

                <label className="auth-field">
                  <span>Email address</span>

                  <input
                    id="email"
                    type="email"
                    name="email"
                    placeholder="you@example.com"
                    value={authData.email}
                    onChange={handleAuthChange}
                    required
                    disabled={loading}
                    autoComplete="email"
                  />
                </label>

                <label className="auth-field">
                  <span>Password</span>

                  <div className="input-wrap">
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      name="password"
                      placeholder="Enter your password"
                      value={authData.password}
                      onChange={handleAuthChange}
                      minLength={8}
                      required
                      disabled={loading}
                      autoComplete={
                        authMode === 'login'
                          ? 'current-password'
                          : 'new-password'
                      }
                    />

                    <button
                      type="button"
                      className="password-toggle"
                      onClick={() => setShowPassword(shown => !shown)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </label>

                {authError && (
                  <p className="auth-message auth-message--error" role="alert">
                    {authError}
                  </p>
                )}

                {authNotice && (
                  <p className="auth-message auth-message--notice" role="status">
                    {authNotice}
                  </p>
                )}

                <button
                  type="submit"
                  className="primary-btn auth-submit"
                  disabled={loading}
                >
                  {loading
                    ? 'Please wait...'
                    : authMode === 'login'
                      ? 'Sign in'
                      : 'Create account'}
                </button>

              </form>

              <p className="auth-terms">
                By continuing, you agree to use InkFlow responsibly.
              </p>

            </aside>

          </section>

          {/* AI CANVAS PREVIEW */}

          <section className="landing-section" id="preview">

            <div className="section-head section-head--center">
              <h2>Your canvas, with AI built in.</h2>
              <p>
                Type what you mean. Watch it become a diagram your
                whole team can edit.
              </p>
            </div>

            <LandingCanvas />

          </section>

          {/* FEATURES */}

          <section className="landing-section" id="features">

            <div className="section-head">
              <h2>More than a whiteboard.</h2>
              <p>
                One workspace to turn scattered thoughts into
                shared understanding.
              </p>
            </div>

            <div className="feature-grid">

              <article className="feature-card">
                <div className="feature-visual">
                  <FeatureVisual variant="ai" />
                </div>
                <h3>Ideas, meet AI.</h3>
                <p>
                  Describe an idea and let AI help turn it into a
                  structured flowchart or software architecture diagram.
                </p>
              </article>

              <article className="feature-card">
                <div className="feature-visual">
                  <FeatureVisual variant="team" />
                </div>
                <h3>Think as a team.</h3>
                <p>
                  Join a shared room, draw together, follow live cursors
                  and keep conversations close to the canvas.
                </p>
              </article>

              <article className="feature-card">
                <div className="feature-visual">
                  <FeatureVisual variant="build" />
                </div>
                <h3>Every thought has a place.</h3>
                <p>
                  Sketch, map processes and save your work so your
                  ideas are ready when you return.
                </p>
              </article>

            </div>

          </section>

          {/* FINAL CTA */}

          <section className="landing-section landing-section--last">

            <div className="cta-band">
              <h2>Start your first board in seconds.</h2>
              <p>
                Create an account, open a board and share the Room ID
                with your team.
              </p>

              <div className="cta-band-actions">
                <button
                  type="button"
                  className="btn-light"
                  onClick={openRegister}
                >
                  Create account
                </button>

                <a className="btn-outline-light" href="#preview">
                  See how it works
                </a>
              </div>
            </div>

          </section>

          {/* FOOTER */}

          <footer className="landing-footer">

            <span className="footer-brand">
              <span className="footer-mark">I</span>
              InkFlow
            </span>

            <span>Think freely. Build together.</span>

            <span>
              &copy; {new Date().getFullYear()} InkFlow
            </span>

          </footer>

        </main>
      )}

      {/* ==================================
          EXISTING SIGNED-IN HOME SCREEN
          PRESERVED
      ================================== */}

      {screen === 'home' && (
        <main className="hero-container">

          <section className="hero-card">

            <div className="hero-illustration">
              <Illustration />
            </div>

            <div className="hero-content">

              <p className="eyebrow">
                YOUR CREATIVE SPACE
              </p>

              <h1>
                Ideas are better<br />
                when shared.
              </h1>

              <p className="hero-description">
                Bring your ideas to life. Draw, brainstorm
                and collaborate with your team in real time.
              </p>

              <button
                className="primary-btn"
                onClick={createBoard}
                disabled={loading}
              >
                {loading ? 'Creating...' : 'Create a board →'}
              </button>

              <button
                className="secondary-btn"
                onClick={() => setScreen('join')}
                disabled={loading}
              >
                Join an existing board
              </button>

            </div>

          </section>

        </main>
      )}

      {/* ==================================
          EXISTING CREATE-ROOM SCREEN
          PRESERVED
      ================================== */}

      {screen === 'create' && (
        <main className="hero-container">

          <section className="room-card">

            <p className="eyebrow">
              INKFLOW WORKSPACE
            </p>

            <h1>Your room is ready!</h1>

            <p>
              Share this unique Room ID with your teammates
              so they can join your workspace.
            </p>

            <div className="room-id-display">
              <h2>{roomId}</h2>
            </div>

            <button
              className="secondary-btn"
              onClick={copyRoomId}
            >
              Copy Room ID
            </button>

            <button
              className="primary-btn"
              onClick={() => setScreen('board')}
            >
              Enter Board →
            </button>

            <button
              className="secondary-btn"
              onClick={() => setScreen('home')}
            >
              Go back
            </button>

          </section>

        </main>
      )}

      {/* ==================================
          EXISTING JOIN-ROOM SCREEN
          PRESERVED
      ================================== */}

      {screen === 'join' && (
        <main className="hero-container">

          <section className="room-card">

            <p className="eyebrow">
              JOIN YOUR TEAM
            </p>

            <h1>Join a board</h1>

            <p>
              Enter the Room ID shared by your teammate.
            </p>

            <input
              type="text"
              placeholder="Enter Room ID"
              value={inputRoom}
              onChange={(e) => setInputRoom(e.target.value)}
              disabled={loading}
            />

            <button
              className="primary-btn"
              onClick={joinBoard}
              disabled={loading}
            >
              {loading ? 'Joining...' : 'Join Board →'}
            </button>

            <button
              className="secondary-btn"
              onClick={() => setScreen('home')}
              disabled={loading}
            >
              Go back
            </button>

          </section>

        </main>
      )}

    </div>
  );
}

export { BoardScreen };
export default App;
