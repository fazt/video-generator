import React from 'react';
import { currentStepOf, progressOf, stepById, stepDetailOf } from '../hooks/useFlowState';

/** Línea de estado de un producto en el listado. */
function statusLine(product) {
  switch (product.status) {
    case 'running': {
      const stepId = currentStepOf(product);
      const step = stepById(stepId);
      const detail = stepDetailOf(product, stepId);
      return { className: 'running', text: `${step?.icon || ''} ${step?.name || 'En proceso'}${detail ? ` · ${detail}` : ''}` };
    }
    case 'completed': {
      // El video sale igual aunque falle la voz o el clip: se avisa de lo que le falta
      const missing = [];
      if (product.steps?.voice?.status === 'error') missing.push('sin voz');
      if (product.steps?.videoClip?.status === 'error') missing.push('sin clip');
      return { className: 'completed', text: `✓ Video listo${missing.length ? ` (${missing.join(', ')})` : ''}` };
    }
    case 'error': {
      const failed = Object.entries(product.steps || {}).find(([, s]) => s?.status === 'error');
      const step = failed ? stepById(failed[0]) : null;
      return { className: 'error', text: `✗ Error${step ? ` en ${step.name}` : ''}` };
    }
    default:
      return { className: 'pending', text: 'En espera' };
  }
}

/** Listado lateral de productos: sustituye al selector y muestra en qué va cada uno. */
function ProductList({ products, selectedIndex, onSelect }) {
  const done = products.filter((p) => p.status === 'completed').length;
  const failed = products.filter((p) => p.status === 'error').length;
  const running = products.filter((p) => p.status === 'running').length;

  return (
    <aside className="product-list">
      <div className="product-list-header">
        <span className="product-list-title">Productos</span>
        <span className="product-list-summary">
          {done}/{products.length} listos
          {running > 0 && ` · ${running} en proceso`}
          {failed > 0 && ` · ${failed} con error`}
        </span>
      </div>

      <div className="product-list-items">
        {products.map((product, index) => {
          const line = statusLine(product);
          return (
            <button
              key={index}
              type="button"
              className={`product-item status-${product.status} ${index === selectedIndex ? 'selected' : ''}`}
              onClick={() => onSelect(index)}
              title={product.nombre}
            >
              <span className="product-item-index">#{index + 1}</span>
              <span className="product-item-body">
                <span className="product-item-name">{product.nombre}</span>
                <span className={`product-item-status ${line.className}`}>
                  {product.status === 'running' && <span className="spinner-small" />}
                  {line.text}
                </span>
                <span className="product-item-progress">
                  <span style={{ width: `${Math.round(progressOf(product) * 100)}%` }} />
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

export default ProductList;
