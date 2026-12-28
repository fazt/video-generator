import React, { useCallback, useEffect, useState } from 'react';
import ReactFlow, { Background, Controls, useEdgesState, useNodesState } from 'reactflow';
import 'reactflow/dist/style.css';

import CustomNode from './components/CustomNode';
import TokenNode from './components/TokenNode';
import PanelLateral from './components/PanelLateral';
import ProductList from './components/ProductList';
import { useFlowState, STEPS, LAYOUT } from './hooks/useFlowState';

const nodeTypes = { customNode: CustomNode, token: TokenNode };

// Zona a encuadrar: las casillas y el espacio de las fichas que pasan por debajo
const ROWS = Math.ceil(STEPS.length / LAYOUT.cols);
const FLOW_BOUNDS = {
  x: LAYOUT.startX,
  y: LAYOUT.nodeY,
  width: (LAYOUT.cols - 1) * LAYOUT.stepX + 330,
  height: (ROWS - 1) * LAYOUT.rowY + LAYOUT.tokenDY + 2 * LAYOUT.tokenGap
};

export default function App() {
  const {
    batch, products, selectedProductIndex, selectProduct,
    nodes: derivedNodes, edges: derivedEdges,
    selectedNode, onNodeClick, closePanel, isConnected, loadBatch
  } = useFlowState();
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [flow, setFlow] = useState(null);

  useEffect(() => setNodes(derivedNodes), [derivedNodes, setNodes]);
  useEffect(() => setEdges(derivedEdges), [derivedEdges, setEdges]);

  // Se encuadra al abrir, al cambiar de tamaño y al abrir o cerrar el panel. Si se hiciera cada vez
  // que aparece una ficha, el diagrama daría saltos mientras avanza el lote.
  const hasNodes = nodes.length > 0;
  const panelOpen = !!selectedNode;
  useEffect(() => {
    if (!flow || !hasNodes) return undefined;
    const fit = () => flow.fitBounds(FLOW_BOUNDS, { padding: 0.06, duration: 350 });
    const timer = setTimeout(fit, 60);
    window.addEventListener('resize', fit);
    return () => { clearTimeout(timer); window.removeEventListener('resize', fit); };
  }, [flow, hasNodes, panelOpen]);

  // El lote llega en ?batch= o es el último abierto en la página principal
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('batch') || localStorage.getItem('currentBatchId');
    if (id) loadBatch(id);
  }, [loadBatch]);

  const onPaneClick = useCallback(() => closePanel(), [closePanel]);
  const product = products[selectedProductIndex];
  const done = products.filter((p) => p.videoReady).length;

  return (
    <div className="flujo">
      <header className="cabecera-flujo">
        <strong>Vista de flujo</strong>
        {product && <span>{product.nombre}</span>}
        <span className="separa" />
        {batch && <span>{done} de {products.length} videos</span>}
        {batch && !isConnected && <span className="estado error">Reconectando</span>}
        <a className="boton" href={batch?.batchId ? `/batch/${encodeURIComponent(batch.batchId)}` : '/'}>Volver al lote</a>
      </header>
      {products.length === 0 ? (
        <div className="vacio">
          <h1>No hay ningún lote abierto</h1>
          <p className="gris">Abre un lote en la página principal y vuelve a la vista de flujo.</p>
          <a className="boton principal" href="/">Ir a los lotes</a>
        </div>
      ) : (
        <div className="cuerpo">
          <ProductList products={products} selectedIndex={selectedProductIndex} onSelect={selectProduct} />
          <div className="lienzo">
            <ReactFlow
              nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
              onNodeClick={onNodeClick} onPaneClick={onPaneClick} onInit={setFlow} nodeTypes={nodeTypes}
              nodesDraggable={false} nodesConnectable={false} minZoom={0.2} attributionPosition="bottom-left"
            >
              <Background color="#2a2a2a" gap={48} size={1} variant="lines" />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
          <PanelLateral details={selectedNode} onClose={closePanel} batchId={batch?.batchId} productIndex={selectedProductIndex}
            product={product} products={products} onSelectProduct={selectProduct} />
        </div>
      )}
    </div>
  );
}
