import React from 'react';
import { currentStepOf, progressOf, stepById, stepDetailOf } from '../hooks/useFlowState';

function statusOf(product) {
  if (product.status === 'running') {
    const id = currentStepOf(product);
    const detail = stepDetailOf(product, id);
    return ['curso', `${stepById(id)?.name || 'En proceso'}${detail ? ` · ${detail}` : ''}`];
  }
  if (product.status === 'error') return ['error', 'Falló'];
  if (!product.videoReady) return ['', 'En espera'];
  if (product.review?.busy) return ['curso', 'Corrigiendo'];
  return product.review?.approved ? ['listo', 'Aprobado'] : ['revisar', 'Por revisar'];
}

/** Listado de productos: elige cuál se ve en el diagrama y muestra en qué va cada uno. */
export default function ProductList({ products, selectedIndex, onSelect }) {
  return (
    <aside className="productos">
      {products.map((product, index) => {
        const [className, text] = statusOf(product);
        const image = product.posterUrl || product.assets?.sceneUrls?.[0] || product.fotoPreviewUrl;
        return (
          <button key={index} type="button" className={index === selectedIndex ? 'elegido' : ''} onClick={() => onSelect(index)}>
            {image ? <img src={image} alt="" /> : <i />}
            <span>
              <strong>{product.nombre}</strong>
              <span className={`estado ${className}`}>{text}</span>
              <span className="avance"><b style={{ width: `${Math.round(progressOf(product) * 100)}%` }} /></span>
            </span>
          </button>
        );
      })}
    </aside>
  );
}
