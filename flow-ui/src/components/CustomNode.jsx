import React from 'react';
import { Handle, Position } from 'reactflow';

function getStatusBadgeClass(status) {
  switch (status) {
    case 'completed': return 'status-badge-completed';
    case 'running': return 'status-badge-running';
    case 'error': return 'status-badge-error';
    default: return 'status-badge-pending';
  }
}

function getStatusText(status) {
  switch (status) {
    case 'completed': return 'Listo';
    case 'running': return 'En curso';
    case 'error': return 'Error';
    default: return 'En espera';
  }
}

const HANDLE_STYLE = { background: '#475569', width: 8, height: 8 };

/** Contadores del lote en esta casilla. */
function Counts({ stepId, counts }) {
  if (!counts) return null;
  if (stepId === 'csv') {
    return <div className="node-counts"><span>{counts.total} productos</span></div>;
  }
  if (stepId === 'video') {
    return (
      <div className="node-counts">
        <span className="count-done" title="Videos terminados">🎬 {counts.done}/{counts.total}</span>
      </div>
    );
  }
  return (
    <div className="node-counts">
      <span className="count-done" title="Productos que ya pasaron por este paso">✓ {counts.done}/{counts.total}</span>
      {counts.error > 0 && <span className="count-error" title="Productos con error en este paso">✗ {counts.error}</span>}
    </div>
  );
}

/**
 * Casilla de un paso. El borde y la etiqueta muestran el estado del producto seleccionado
 * en el listado; los contadores, el del lote entero. Si hay productos trabajando aquí, se ilumina.
 */
function CustomNode({ data, selected }) {
  const { id, name, icon, model, status, counts, active } = data;

  const nodeClasses = [
    'custom-node',
    `status-${status}`,
    active > 0 ? 'has-active' : '',
    selected ? 'selected' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={nodeClasses}>
      <Handle type="target" id="left" position={Position.Left} style={HANDLE_STYLE} />
      <Handle type="target" id="top" position={Position.Top} style={HANDLE_STYLE} />

      <div className="node-header">
        <span className="node-icon">{icon}</span>
        <span className="node-title">{name}</span>
      </div>

      {model && <div className="node-model">{model}</div>}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginTop: '0.5rem' }}>
        <span className={`node-status-badge ${getStatusBadgeClass(status)}`}>
          {status === 'running' && <span className="spinner-small" style={{ display: 'inline-block' }} />}
          {status === 'completed' && '✓'}
          {status === 'error' && '✗'}
          {status === 'pending' && '○'}
          {' '}
          {getStatusText(status)}
        </span>
        <Counts stepId={id} counts={counts} />
      </div>

      <Handle type="source" id="right" position={Position.Right} style={HANDLE_STYLE} />
      <Handle type="source" id="bottom" position={Position.Bottom} style={HANDLE_STYLE} />
    </div>
  );
}

export default CustomNode;
