import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactFlow, {
  MiniMap,
  Controls,
  Background,
  Panel,
  useNodesState,
  useEdgesState,
} from 'reactflow';
import 'reactflow/dist/style.css';

import CustomNode from './components/CustomNode';
import TokenNode from './components/TokenNode';
import PanelLateral from './components/PanelLateral';
import ProductList from './components/ProductList';
import { useFlowState, STEPS, LAYOUT } from './hooks/useFlowState';

// Tipos de nodos personalizados
const nodeTypes = {
  customNode: CustomNode,
  token: TokenNode,
};

function minimapColor(node) {
  if (node.type === 'token') return '#a5b4fc';
  switch (node.data?.status) {
    case 'completed': return '#10b981';
    case 'running': return '#6366f1';
    case 'error': return '#ef4444';
    default: return '#f59e0b';
  }
}

// Zona a encuadrar: las casillas y el espacio de las fichas que pasan por debajo
const ROWS = Math.ceil(STEPS.length / LAYOUT.cols);
const FLOW_BOUNDS = {
  x: LAYOUT.startX - 20,
  y: LAYOUT.nodeY - 20,
  width: (LAYOUT.cols - 1) * LAYOUT.stepX + 280,
  height: (ROWS - 1) * LAYOUT.rowY + LAYOUT.tokenDY + LAYOUT.tokenLanes * LAYOUT.tokenGap + 20,
};

function App() {
  const {
    batch,
    products,
    selectedProductIndex,
    selectProduct,
    nodes: derivedNodes,
    edges: derivedEdges,
    selectedNode,
    onNodeClick,
    closePanel,
    isConnected,
    loadBatch,
  } = useFlowState();

  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [flowInstance, setFlowInstance] = useState(null);
  const fitted = useRef(false);

  // Sincronizar nodos/conexiones con el estado del lote
  useEffect(() => setNodes(derivedNodes), [derivedNodes, setNodes]);
  useEffect(() => setEdges(derivedEdges), [derivedEdges, setEdges]);

  // Encuadrar una sola vez (y al cambiar el tamaño de la ventana): si se reencuadrara cada vez
  // que aparece o desaparece una ficha, el diagrama daría saltos mientras avanza el lote.
  useEffect(() => {
    if (!flowInstance || nodes.length === 0) return undefined;
    const fit = () => flowInstance.fitBounds(FLOW_BOUNDS, { padding: 0.08 });
    if (!fitted.current) {
      fitted.current = true;
      setTimeout(fit, 50);
    }
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [flowInstance, nodes.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cargar lote al montar: desde ?batch= o el último abierto en el dashboard
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const batchId = urlParams.get('batch') || localStorage.getItem('currentBatchId');
    if (batchId) loadBatch(batchId);
  }, [loadBatch]);

  const onPaneClick = useCallback(() => closePanel(), [closePanel]);

  const hasNoData = products.length === 0;
  const selectedProduct = products[selectedProductIndex];

  return (
    <div style={{ width: '100vw', height: '100vh', background: '#0f172a' }}>
      <TopBar isConnected={isConnected} batch={batch} products={products} />

      {!hasNoData && (
        <ProductList products={products} selectedIndex={selectedProductIndex} onSelect={selectProduct} />
      )}

      <div className={`flow-container ${hasNoData ? '' : 'with-list'}`}>
        {hasNoData ? (
          <EmptyState />
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
            onPaneClick={onPaneClick}
            onInit={setFlowInstance}
            nodeTypes={nodeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            minZoom={0.2}
            attributionPosition="bottom-left"
            defaultEdgeOptions={{
              type: 'smoothstep',
              animated: false,
              style: { strokeWidth: 3, stroke: '#475569' },
            }}
          >
            <Background color="#334155" gap={20} offset={5} />
            <Controls showInteractive={false} />
            <MiniMap
              style={{ width: 180, height: 120 }}
              nodeStrokeColor="#334155"
              nodeBorderRadius={8}
              maskColor="rgba(15, 23, 42, 0.8)"
              nodeColor={minimapColor}
            />
            {selectedProduct && (
              <Panel position="top-left" className="flow-legend">
                Casillas: <strong>#{selectedProductIndex + 1} {selectedProduct.nombre}</strong>
                <span> · Contadores: todo el lote · Las fichas son los productos en proceso</span>
              </Panel>
            )}
          </ReactFlow>
        )}
      </div>

      <PanelLateral
        details={selectedNode}
        onClose={closePanel}
        productIndex={selectedProductIndex}
        product={selectedProduct}
        onSelectProduct={selectProduct}
      />
    </div>
  );
}

// Barra superior: lote, progreso y conexión en vivo
function TopBar({ isConnected, batch, products }) {
  const done = products.filter((p) => p.videoReady).length;
  return (
    <div className="top-bar">
      <div className="top-bar-left">
        <a href={batch?.batchId ? `/batch/${encodeURIComponent(batch.batchId)}` : '/'} className="top-bar-back">
          ← Volver
        </a>
        <div style={{ width: 1, height: 24, background: '#334155' }} />
        <span className="top-bar-title">
          🔄 Flujo de Generación
          {batch?.batchId && <span className="top-bar-batch">Lote: {batch.batchId}</span>}
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem' }}>
        {products.length > 0 && (
          <span style={{ fontSize: '0.8125rem', color: '#cbd5e1' }}>
            🎬 {done}/{products.length} videos
          </span>
        )}
        {/* Estado de conexión (un lote terminado ya no necesita conexión en vivo) */}
        {batch && (
          <div className="top-bar-status">
            <span
              className={`status-dot ${isConnected ? 'connected' : ''}`}
              style={{ background: batch.status === 'completed' ? '#94a3b8' : isConnected ? '#10b981' : '#ef4444' }}
            />
            <span style={{ fontSize: '0.8125rem', color: '#94a3b8' }}>
              {batch.status === 'completed' ? 'Lote terminado' : isConnected ? 'En vivo' : 'Reconectando…'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

// Sin lote cargado
function EmptyState() {
  return (
    <div className="empty-state">
      <div className="empty-icon">🔄</div>
      <div className="empty-title">Sin lote seleccionado</div>
      <div className="empty-description">
        Abre esta vista desde el dashboard principal con un lote abierto (botón «🔄 Flujo»),
        o indica el lote en la URL: <code>?batch=ID_DEL_LOTE</code>
      </div>
      <div style={{ marginTop: '2rem' }}>
        <a href="/" className="btn btn-primary" style={{ textDecoration: 'none' }}>
          ← Ir al Dashboard
        </a>
      </div>
    </div>
  );
}

export default App;
