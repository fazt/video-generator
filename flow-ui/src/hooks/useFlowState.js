import { useState, useEffect, useCallback, useRef, useMemo } from 'react';

// Definición de pasos/nodos del flujo
export const STEPS = [
  { id: 'csv', name: 'CSV', icon: '📄', model: null, description: 'Datos del producto cargados' },
  { id: 'analysis', name: 'Análisis', icon: '🔍', model: 'seed-2-0-lite-260428', description: 'Análisis de producto con LLM' },
  { id: 'copy', name: 'Copy', icon: '✍️', model: 'seed-2-0-lite-260428', description: 'Generación de guion y textos' },
  { id: 'voice', name: 'Voz', icon: '🎙️', model: 'dola-seed-audio-1-5-261128', description: 'Generación de narración' },
  { id: 'images', name: 'Imágenes', icon: '🖼️', model: 'dola-seedream-5-5-261028', description: 'Generación de 3 escenas' },
  { id: 'videoClip', name: 'Clip', icon: '🎬', model: 'seedance-1-0-pro-fast-251015', description: 'Animación de imagen a video' },
  { id: 'composition', name: 'Composición', icon: '⚡', model: 'ffmpeg', description: 'Montaje final del video' },
  { id: 'video', name: 'Video Final', icon: '✅', model: null, description: 'Video listo para descargar' },
];

// Pasos que el servidor ejecuta, en orden, para cada producto
export const PIPELINE = ['analysis', 'copy', 'voice', 'images', 'videoClip', 'composition'];

// Estados de la tarea del clip que devuelve ModelArk
export const STEP_DETAIL_ES = { queued: 'en cola', running: 'generando', succeeded: 'descargando' };

// Disposición del diagrama (coordenadas de React Flow): 2 filas de 4 casillas, de izquierda a derecha.
// En una sola fila de 8 el diagrama quedaba diminuto en una pantalla normal.
export const LAYOUT = {
  startX: 50,
  nodeY: 0,
  cols: 4,
  stepX: 290,       // casilla (240) + separación
  rowY: 340,        // distancia entre filas (deja sitio a las fichas)
  tokenDY: 130,     // primera ficha, debajo de su casilla
  tokenGap: 44,     // separación entre fichas en la misma casilla
  tokenLanes: 3,    // espacio reservado al encuadrar (el servidor procesa 2 en paralelo por defecto)
};

export function stepPosition(i) {
  return {
    x: LAYOUT.startX + (i % LAYOUT.cols) * LAYOUT.stepX,
    y: LAYOUT.nodeY + Math.floor(i / LAYOUT.cols) * LAYOUT.rowY,
  };
}

export const stepById = (id) => STEPS.find((s) => s.id === id);

/** Paso en el que está ahora un producto en proceso (null si no está en proceso). */
export function currentStepOf(product) {
  if (!product || product.status !== 'running') return null;
  const steps = product.steps || {};
  const running = PIPELINE.find((id) => steps[id]?.status === 'running');
  if (running) return running;
  // Entre un paso y el siguiente: el primero que aún no terminó
  return PIPELINE.find((id) => !['completed', 'error'].includes(steps[id]?.status)) || 'composition';
}

/** Texto corto de lo que está haciendo el paso (p. ej. "escena 2/3", "en cola"). */
export function stepDetailOf(product, stepId) {
  const detail = product?.steps?.[stepId]?.detail;
  return detail ? STEP_DETAIL_ES[detail] || detail : '';
}

/** Pasos del pipeline ya terminados (para la barra de progreso de cada producto). */
export function progressOf(product) {
  if (product?.status === 'completed') return 1;
  const steps = product?.steps || {};
  return PIPELINE.filter((id) => ['completed', 'error'].includes(steps[id]?.status)).length / PIPELINE.length;
}

// Obtiene el status de un paso a partir del producto
export function getStepStatus(product, stepId) {
  if (!product) return 'pending';
  if (stepId === 'csv') return product.nombre ? 'completed' : 'pending';
  if (stepId === 'video') return product.videoReady ? 'completed' : product.status === 'error' ? 'error' : 'pending';
  return product.steps?.[stepId]?.status || 'pending';
}

/** Contadores del lote para cada casilla. */
function countsFor(products, stepId) {
  const total = products.length;
  if (stepId === 'csv') return { total };
  if (stepId === 'video') return { total, done: products.filter((p) => p.videoReady).length };
  let done = 0;
  let error = 0;
  for (const p of products) {
    const status = p.steps?.[stepId]?.status;
    if (status === 'completed') done++;
    else if (status === 'error') error++;
  }
  return { total, done, error };
}

/**
 * Nodos del diagrama:
 *  - una casilla por paso, con el estado del producto seleccionado y los contadores del lote
 *  - una ficha por producto en proceso, colocada debajo de la casilla del paso en el que está
 *    (al avanzar cambia de posición y el CSS la anima hasta la casilla siguiente)
 */
export function buildNodes(products, selectedIndex, selectedStepId) {
  const selected = products[selectedIndex] || null;
  const nodes = STEPS.map((step, i) => ({
    id: step.id,
    type: 'customNode',
    position: stepPosition(i),
    draggable: false,
    selected: step.id === selectedStepId,
    data: {
      ...step,
      status: getStepStatus(selected, step.id),
      counts: countsFor(products, step.id),
      active: 0,
    },
  }));

  const slots = {};
  products.forEach((product, index) => {
    const stepId = currentStepOf(product);
    if (!stepId) return;
    const stepIndex = STEPS.findIndex((s) => s.id === stepId);
    const slot = (slots[stepId] = (slots[stepId] || 0) + 1) - 1;
    nodes[stepIndex].data.active += 1;
    const base = stepPosition(stepIndex);
    nodes.push({
      id: `token-${index}`,
      type: 'token',
      position: { x: base.x + 10, y: base.y + LAYOUT.tokenDY + slot * LAYOUT.tokenGap },
      draggable: false,
      selectable: false,
      data: {
        index,
        nombre: product.nombre,
        detail: stepDetailOf(product, stepId),
        selected: index === selectedIndex,
      },
    });
  });

  return nodes;
}

// Conexiones: se animan las que llevan a una casilla con productos trabajando en ella
export function buildEdges(nodes = []) {
  const active = new Set(nodes.filter((n) => n.type === 'customNode' && n.data.active > 0).map((n) => n.id));
  const edges = [];
  for (let i = 0; i < STEPS.length - 1; i++) {
    // Al final de una fila la conexión baja a la primera casilla de la fila siguiente
    const wraps = i % LAYOUT.cols === LAYOUT.cols - 1;
    edges.push({
      id: `e-${STEPS[i].id}-${STEPS[i + 1].id}`,
      source: STEPS[i].id,
      target: STEPS[i + 1].id,
      sourceHandle: wraps ? 'bottom' : 'right',
      targetHandle: wraps ? 'top' : 'left',
      animated: active.has(STEPS[i + 1].id),
      type: 'smoothstep',
    });
  }
  return edges;
}

// Obtiene detalles de un paso para el panel lateral
export function getStepDetails(product, stepId, products = []) {
  const step = stepById(stepId);
  if (!step) return null;

  // El CSV no es de un producto: es el listado completo del lote
  if (stepId === 'csv') {
    return {
      step,
      status: products.length ? 'completed' : 'pending',
      latency: null,
      result: { type: 'csvList', data: products },
      error: null,
      stepData: null,
      wide: true,
    };
  }

  if (!product) return null;

  const status = getStepStatus(product, stepId);
  const stepData = product.steps?.[stepId];
  const assets = product.assets || {};
  let result = null;
  let error = stepData?.error || null;
  const latency = stepData?.ms || null;

  switch (stepId) {
    case 'analysis':
      if (product.analysis) result = { type: 'json', data: product.analysis };
      break;
    case 'copy':
      if (product.copy) result = { type: 'copy', data: product.copy };
      break;
    case 'voice':
      if (assets.voiceUrl) result = { type: 'audio', data: assets.voiceUrl };
      break;
    case 'images':
      if (assets.sceneUrls?.length) result = { type: 'images', data: assets.sceneUrls };
      else if (stepData?.detail) result = { type: 'detail', data: stepData.detail };
      break;
    case 'videoClip':
      if (assets.clipUrl) result = { type: 'video', data: assets.clipUrl };
      else if (stepData?.detail) result = { type: 'detail', data: stepDetailOf(product, stepId) };
      break;
    case 'composition':
      if (status === 'completed') result = { type: 'text', data: 'Composición completada con FFmpeg' };
      break;
    case 'video':
      error = product.status === 'error' ? product.error : null;
      if (product.videoReady) {
        result = {
          type: 'finalVideo',
          data: { downloadUrl: product.downloadUrl, previewUrl: product.previewUrl, posterUrl: product.posterUrl },
        };
      }
      break;
    default:
      break;
  }

  return { step, status, latency, result, error, stepData };
}

// Hook principal para manejar el estado del flujo
export function useFlowState() {
  const [batch, setBatch] = useState(null);
  const [products, setProducts] = useState([]);
  const [selectedProductIndex, setSelectedProductIndex] = useState(0);
  const [selectedStepId, setSelectedStepId] = useState(null);
  const [isConnected, setIsConnected] = useState(false);

  const eventSourceRef = useRef(null);

  // Conectar SSE para actualizaciones en vivo
  const connectSSE = useCallback((batchId) => {
    if (eventSourceRef.current) eventSourceRef.current.close();

    const es = new EventSource(`/api/batch/${encodeURIComponent(batchId)}/events`);
    eventSourceRef.current = es;

    es.onopen = () => setIsConnected(true);
    // EventSource se reconecta solo (el servidor manda retry: 3000); aquí solo se refleja el estado
    es.onerror = () => setIsConnected(false);

    // Estado completo (al conectar y al reconectar)
    es.addEventListener('state', (event) => {
      try {
        const data = JSON.parse(event.data);
        setBatch(data);
        if (data.products) setProducts(data.products);
      } catch (e) {
        console.error('Error parseando SSE state:', e);
      }
    });

    // Actualización de un producto: el servidor manda el producto tal cual (con su index)
    es.addEventListener('product_update', (event) => {
      try {
        const data = JSON.parse(event.data);
        setProducts((prev) => {
          if (data.index === undefined || !prev[data.index]) return prev;
          const updated = [...prev];
          updated[data.index] = data;
          return updated;
        });
      } catch (e) {
        console.error('Error parseando SSE product_update:', e);
      }
    });

    // Contadores y estado del lote
    es.addEventListener('batch_update', (event) => {
      try {
        const data = JSON.parse(event.data);
        setBatch((prev) => (prev ? { ...prev, ...data } : prev));
      } catch (e) {
        console.error('Error parseando SSE batch_update:', e);
      }
    });

    // Lote terminado
    es.addEventListener('batch_complete', (event) => {
      try {
        const data = JSON.parse(event.data);
        setBatch(data);
        if (data.products) setProducts(data.products);
        setIsConnected(false);
        es.close();
      } catch (e) {
        console.error('Error parseando SSE batch_complete:', e);
      }
    });
  }, []);

  // Cargar lote desde la URL o localStorage
  const loadBatch = useCallback(async (batchId) => {
    if (!batchId) return;
    try {
      const res = await fetch(`/api/batch/${encodeURIComponent(batchId)}`);
      if (!res.ok) {
        console.error('Error cargando lote:', res.status);
        return;
      }
      const data = await res.json();
      setBatch(data);
      setProducts(data.products || []);
      // Si hay productos en proceso, empezar mostrando el primero de ellos
      const firstRunning = (data.products || []).findIndex((p) => p.status === 'running');
      setSelectedProductIndex(firstRunning >= 0 ? firstRunning : 0);
      connectSSE(batchId);
    } catch (err) {
      console.error('Error cargando lote:', err);
    }
  }, [connectSSE]);

  // Nodos y conexiones derivados del estado (se recalculan con cada actualización en vivo)
  const nodes = useMemo(
    () => (products.length ? buildNodes(products, selectedProductIndex, selectedStepId) : []),
    [products, selectedProductIndex, selectedStepId]
  );
  const edges = useMemo(() => (nodes.length ? buildEdges(nodes) : []), [nodes]);

  // Cambiar producto (el panel, si está abierto, pasa a mostrar el mismo paso del nuevo producto)
  const selectProduct = useCallback((index) => {
    setSelectedProductIndex(index);
  }, []);

  // Click en un nodo: una casilla abre su detalle; una ficha selecciona su producto
  const onNodeClick = useCallback((event, node) => {
    if (node.type === 'token') {
      setSelectedProductIndex(node.data.index);
      return;
    }
    setSelectedStepId(node.id);
  }, []);

  const closePanel = useCallback(() => setSelectedStepId(null), []);

  // Detalles del paso seleccionado, recalculados con cada actualización en vivo
  const selectedNode = selectedStepId
    ? getStepDetails(products[selectedProductIndex] || null, selectedStepId, products)
    : null;

  // Limpiar al desmontar
  useEffect(() => () => eventSourceRef.current?.close(), []);

  return {
    batch,
    products,
    selectedProductIndex,
    selectProduct,
    nodes,
    edges,
    selectedNode,
    onNodeClick,
    closePanel,
    isConnected,
    loadBatch,
  };
}

export default useFlowState;
