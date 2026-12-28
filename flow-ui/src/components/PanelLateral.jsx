import React from 'react';
import Revision from './Revision';
import { STATUS_CLASS, STATUS_TEXT } from './CustomNode';

const seconds = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
const LABELS = { puntos_fuertes: 'Puntos fuertes', beneficios: 'Beneficios', publico_objetivo: 'Público', tono_recomendado: 'Tono' };

function CsvTable({ products, selectedIndex, onSelect }) {
  return (
    <table className="tabla">
      <thead><tr><th>Imagen</th><th>Nombre</th><th>Características</th><th>Precio</th></tr></thead>
      <tbody>
        {products.map((p, i) => (
          <tr key={i} className={i === selectedIndex ? 'elegida' : ''} onClick={() => onSelect(i)}>
            <td>{p.fotoPreviewUrl ? <img src={p.fotoPreviewUrl} alt="" /> : <span className="gris">{p.photoMissing ? 'falta' : 'sin imagen'}</span>}</td>
            <td><strong>{p.nombre}</strong></td>
            <td>{p.caracteristicas}</td>
            <td className="mono">{p.precio}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Result({ result }) {
  const { type, data } = result;
  switch (type) {
    case 'json':
      return (
        <dl className="analisis">
          {Object.entries(data).map(([key, value]) => (
            <React.Fragment key={key}>
              <dt>{LABELS[key] || key}</dt>
              <dd>{Array.isArray(value) ? value.map((v, i) => <p key={i}>{String(v)}</p>) : String(value)}</dd>
            </React.Fragment>
          ))}
        </dl>
      );
    case 'audio': return <audio controls preload="none" src={data} />;
    case 'images': return <div className="tira">{data.map((u, i) => <img key={u} src={u} alt={`Escena ${i + 1}`} />)}</div>;
    case 'video': return <video controls muted loop playsInline src={data} />;
    case 'finalVideo': return <video controls playsInline preload="metadata" poster={data.posterUrl || undefined} src={data.previewUrl} />;
    case 'detail': return <p>{data}</p>;
    default: return null;
  }
}

/** Detalle del paso elegido: su resultado y, si el video ya está generado, los controles de revisión. */
export default function PanelLateral({ details, onClose, batchId, productIndex, product, products, onSelectProduct }) {
  if (!details) return null;
  const { step, status, latency, result, error } = details;
  const isCsv = result?.type === 'csvList';
  // El texto se lee en los propios campos de edición cuando ya se puede revisar
  const copy = step.id === 'copy' && product?.copy && !product.videoReady ? product.copy : null;

  return (
    <aside className={`detalle ${isCsv ? 'ancho' : ''}`}>
      <header>
        <div>
          <h2>{isCsv ? `${products.length} productos del CSV` : step.name}</h2>
          {!isCsv && <p className="gris">{product?.nombre}</p>}
        </div>
        <button type="button" className="boton plano" onClick={onClose}>Cerrar</button>
      </header>
      {isCsv ? <CsvTable products={products} selectedIndex={productIndex} onSelect={onSelectProduct} /> : (
        <>
          <div className="ficha-paso">
            <span className={`estado ${STATUS_CLASS[status] || ''}`}>{STATUS_TEXT[status] || 'En espera'}</span>
            {latency && <span className="mono">{seconds(latency)}</span>}
            {step.model && <span className="mono">{step.model}</span>}
          </div>
          {error && <div className="aviso rojo">{error}</div>}
          {copy && Object.values(copy).map((text, i) => <p key={i} className="cita">{String(text)}</p>)}
          {result && <Result result={result} />}
          {product && <Revision batchId={batchId} product={product} stepId={step.id} />}
        </>
      )}
    </aside>
  );
}
