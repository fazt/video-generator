import React from 'react';
import { Handle, Position } from 'reactflow';

export const STATUS_TEXT = { completed: 'Listo', running: 'En curso', error: 'Error', pending: 'En espera' };
export const STATUS_CLASS = { completed: 'listo', running: 'curso', error: 'error', pending: '' };

function countText(id, counts) {
  if (!counts) return '';
  if (id === 'csv') return `${counts.total} productos`;
  if (id === 'video') return `${counts.approved}/${counts.done} aprobados`;
  return `${counts.done}/${counts.total}${counts.error ? ` · ${counts.error} con error` : ''}`;
}

/**
 * Casilla de un paso. El borde y el estado son los del producto elegido en el listado;
 * los contadores, los del lote entero. Si hay productos trabajando aquí, se ilumina.
 */
export default function CustomNode({ data, selected }) {
  const { id, name, model, status, counts, active } = data;
  return (
    <div className={`casilla ${STATUS_CLASS[status] || ''} ${active > 0 ? 'activa' : ''} ${selected ? 'elegida' : ''}`}>
      <Handle type="target" id="left" position={Position.Left} />
      <Handle type="target" id="top" position={Position.Top} />
      <strong>{name}</strong>
      <span className="modelo">{model || 'en tu servidor'}</span>
      <div>
        <span className={`estado ${STATUS_CLASS[status] || ''}`}>{STATUS_TEXT[status] || 'En espera'}</span>
        <span className="cuenta">{countText(id, counts)}</span>
      </div>
      <Handle type="source" id="right" position={Position.Right} />
      <Handle type="source" id="bottom" position={Position.Bottom} />
    </div>
  );
}
