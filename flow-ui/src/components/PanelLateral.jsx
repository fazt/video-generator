import React from 'react';

function PanelLateral({ details, onClose, productIndex, product, onSelectProduct }) {
  if (!details) {
    return (
      <div className="panel-lateral">
        <div className="panel-header">
          <span className="panel-title">Sin selección</span>
          <button className="panel-close" onClick={onClose}>✕</button>
        </div>
        <div className="panel-body">
          <div className="empty-state" style={{ paddingTop: '4rem' }}>
            <div className="empty-icon">👆</div>
            <div className="empty-title">Haz clic en un nodo</div>
            <div className="empty-description">
              Clickea cualquier nodo del flujo para ver sus detalles, resultado y latencia.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const { step, status, latency, result, error, stepData, wide } = details;

  // CSV: el listado completo del lote, no un producto
  if (result?.type === 'csvList') {
    return (
      <div className="panel-lateral open wide">
        <div className="panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '1.25rem' }}>{step.icon}</span>
            <span className="panel-title">CSV · {result.data.length} productos</span>
          </div>
          <button className="panel-close" onClick={onClose}>✕</button>
        </div>
        <div className="panel-body">
          <CsvTable products={result.data} selectedIndex={productIndex} onSelect={onSelectProduct} />
        </div>
      </div>
    );
  }

  return (
    <div className={`panel-lateral open ${wide ? 'wide' : ''}`}>
      <div className="panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
          <span style={{ fontSize: '1.25rem' }}>{step.icon}</span>
          <span className="panel-title">{step.name}</span>
          <span className={`node-status-badge ${getStatusBadgeClass(status)}`}>
            {getStatusText(status)}
          </span>
        </div>
        <button className="panel-close" onClick={onClose}>✕</button>
      </div>

      <div className="panel-body">
        {/* Información básica */}
        <div className="panel-section">
          <div className="panel-section-title">Información</div>
          
          {step.model && (
            <div className="panel-info-row">
              <span className="panel-info-label">Modelo</span>
              <span className="panel-info-value">{step.model}</span>
            </div>
          )}

          <div className="panel-info-row">
            <span className="panel-info-label">Producto</span>
            <span className="panel-info-value">#{productIndex + 1}{product?.nombre ? ` · ${product.nombre}` : ''}</span>
          </div>

          {latency && (
            <div className="panel-info-row">
              <span className="panel-info-label">Latencia</span>
              <span className="panel-info-value">{formatLatency(latency)}</span>
            </div>
          )}

          <div className="panel-info-row">
            <span className="panel-info-label">Estado</span>
            <span 
              className="panel-info-value"
              style={{ color: getStatusColor(status) }}
            >
              {getStatusText(status)}
            </span>
          </div>
        </div>

        {/* Error */}
        {error && (
          <div className="panel-section">
            <div className="panel-section-title" style={{ color: '#ef4444' }}>Error</div>
            <div className="panel-error">{error}</div>
          </div>
        )}

        {/* Resultado */}
        {result && (
          <div className="panel-section">
            <div className="panel-section-title">Resultado</div>
            <RenderResult result={result} />
          </div>
        )}

        {/* Paso raw data (para debug) */}
        {stepData && Object.keys(stepData).length > 0 && (
          <div className="panel-section">
            <div className="panel-section-title">Datos del paso</div>
            <div className="panel-result">
              <pre>{JSON.stringify(stepData, null, 2)}</pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Listado completo del CSV: las columnas que se cargaron y en qué va cada producto
function CsvTable({ products, selectedIndex, onSelect }) {
  return (
    <div className="csv-table-wrapper">
      <p className="csv-table-hint">Columnas: nombre, características, precio y foto. Haz clic en una fila para seleccionar el producto.</p>
      <table className="csv-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Nombre</th>
            <th>Características</th>
            <th>Precio</th>
            <th>Foto</th>
            <th>Estado</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p, i) => (
            <tr key={i} className={i === selectedIndex ? 'selected' : ''} onClick={() => onSelect?.(i)}>
              <td className="csv-index">{i + 1}</td>
              <td className="csv-name">{p.nombre}</td>
              <td className="csv-desc">{p.caracteristicas || '—'}</td>
              <td className="csv-price">{p.precio || '—'}</td>
              <td className="csv-photo">
                {p.assets?.photoUrl
                  ? <img src={p.assets.photoUrl} alt={`Foto de ${p.nombre}`} loading="lazy" />
                  : p.photoMissing
                    ? <span title={p.photoError || 'Imagen no encontrada'}>⚠️</span>
                    : p.foto ? '✓' : '—'}
              </td>
              <td>
                <span className={`node-status-badge ${getStatusBadgeClass(p.status)}`}>
                  {productStatusText(p.status)}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function productStatusText(status) {
  switch (status) {
    case 'completed': return '✓ Video listo';
    case 'running': return 'En proceso';
    case 'error': return '✗ Error';
    default: return 'En espera';
  }
}

// Renderizador de resultados según tipo
function RenderResult({ result }) {
  const { type, data } = result;

  switch (type) {
    case 'json':
    case 'analysis':
      return (
        <div className="panel-result">
          <pre>{JSON.stringify(data, null, 2)}</pre>
        </div>
      );

    case 'copy':
      return (
        <div className="panel-result-text" style={{ lineHeight: '1.8' }}>
          <div style={{ marginBottom: '1rem', padding: '0.75rem', background: 'var(--bg)', borderRadius: '0.375rem', border: '1px solid var(--border)' }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>🎙️ Guion de voz</div>
            <p style={{ margin: 0, fontStyle: 'italic' }}>{data.guion_voz}</p>
          </div>

          <div style={{ display: 'grid', gap: '0.5rem' }}>
            <div style={{ padding: '0.75rem', background: 'var(--bg)', borderRadius: '0.375rem', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>📝 Texto escena 1</div>
              <p style={{ margin: 0 }}>{data.texto_escena_1}</p>
            </div>
            <div style={{ padding: '0.75rem', background: 'var(--bg)', borderRadius: '0.375rem', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>📝 Texto escena 2</div>
              <p style={{ margin: 0 }}>{data.texto_escena_2}</p>
            </div>
            <div style={{ padding: '0.75rem', background: 'var(--bg)', borderRadius: '0.375rem', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>📝 Texto escena 3</div>
              <p style={{ margin: 0 }}>{data.texto_escena_3}</p>
            </div>
            {data.cta && (
              <div style={{ padding: '0.75rem', background: 'var(--success-bg)', borderRadius: '0.375rem', border: '1px solid var(--success)' }}>
                <div style={{ fontSize: '0.7rem', color: 'var(--success)', marginBottom: '0.25rem' }}>🎯 CTA (Call to Action)</div>
                <p style={{ margin: 0, color: 'var(--success)', fontWeight: 600 }}>{data.cta}</p>
              </div>
            )}
          </div>
        </div>
      );

    case 'audio':
      return (
        <div className="panel-result-text">
          <div className="audio-label" style={{ marginBottom: '0.5rem' }}>🎵 Narración</div>
          <audio controls preload="none" src={data} style={{ width: '100%' }} />
        </div>
      );

    case 'images':
      return (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.5rem' }}>
          {data.map((url, i) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer" title={`Escena ${i + 1}`}>
              <img src={url} alt={`Escena ${i + 1}`} loading="lazy"
                style={{ width: '100%', aspectRatio: '9 / 16', objectFit: 'cover', borderRadius: '0.375rem', display: 'block' }} />
            </a>
          ))}
        </div>
      );

    case 'video':
      return (
        <video controls playsInline preload="metadata" src={data}
          style={{ width: '100%', maxHeight: '420px', background: '#000', borderRadius: '0.375rem' }} />
      );

    case 'finalVideo':
      return (
        <div className="panel-result-text">
          <div style={{ marginBottom: '1rem' }}>
            <p><strong>✅ Video final listo</strong></p>
          </div>
          {data.previewUrl && (
            <video controls playsInline preload={data.posterUrl ? 'none' : 'metadata'} poster={data.posterUrl || undefined}
              src={data.previewUrl}
              style={{ width: '100%', maxHeight: '420px', background: '#000', borderRadius: '0.375rem', marginBottom: '0.75rem' }} />
          )}
          {data.downloadUrl && (
            <a 
              href={data.downloadUrl} 
              className="btn btn-primary" 
              style={{ textDecoration: 'none', display: 'inline-flex', width: '100%' }}
              download
            >
              ⬇️ Descargar video
            </a>
          )}
        </div>
      );

    case 'text':
    case 'detail':
      return (
        <div className="panel-result-text">{data}</div>
      );

    default:
      return (
        <div className="panel-result">
          <pre>{JSON.stringify(data, null, 2)}</pre>
        </div>
      );
  }
}

// Funciones helper
function formatLatency(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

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

function getStatusColor(status) {
  switch (status) {
    case 'completed': return '#10b981';
    case 'running': return '#6366f1';
    case 'error': return '#ef4444';
    default: return '#f59e0b';
  }
}

export default PanelLateral;
