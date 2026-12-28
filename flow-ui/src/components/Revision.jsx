import React, { useEffect, useState } from 'react';

const CHECKS = [['apariencia', 'Apariencia'], ['especificaciones', 'Especificaciones'], ['precio', 'Precio'], ['promesa', 'Promesa']];
const FIELDS = [['guion_voz', 'Guion de la voz', 4], ['texto_escena_1', 'Escena 1', 1], ['texto_escena_2', 'Escena 2', 1], ['texto_escena_3', 'Escena 3', 1], ['cta', 'Llamado final', 1]];
const TARGETS = { voice: 'voice', images: 'image', videoClip: 'clip' };
const HINTS = {
  voice: 'Por ejemplo: lee «30 h» como «treinta horas»',
  images: 'Por ejemplo: los audífonos son negros',
  videoClip: 'Por ejemplo: cámara más lenta'
};

async function send(path, method, body) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Error ${res.status}`);
  return data;
}

function Media({ target, url }) {
  if (target === 'image') return <img src={url} alt="" />;
  if (target === 'clip') return <video src={url} controls muted loop playsInline />;
  return <audio src={url} controls preload="none" />;
}

/** Antes y después de la última corrección de una pieza. */
function LastChange({ changes }) {
  const change = changes.at(-1);
  if (!change) return null;
  const text = (side) => change.campos.map((f) => <p key={f}>{change[side][f]}</p>);
  return (
    <section>
      <h3>Antes y después</h3>
      {change.comment && <p className="gris">«{change.comment}»</p>}
      <div className={`lados ${change.target === 'copy' || change.target === 'voice' ? 'apilados' : ''}`}>
        <div><b>Antes</b>{change.target === 'copy' ? text('antes') : <Media target={change.target} url={change.antes} />}</div>
        <div><b>Después</b>{change.target === 'copy' ? text('despues') : <Media target={change.target} url={change.despues} />}</div>
      </div>
    </section>
  );
}

/** Controles de revisión del paso abierto en el panel: editar, regenerar, comparar, aprobar y exportar. */
export default function Revision({ batchId, product, stepId }) {
  const [draft, setDraft] = useState({});
  const [comment, setComment] = useState('');
  const [scene, setScene] = useState(1);
  const [checks, setChecks] = useState({});
  const [error, setError] = useState(null);
  const changes = product.review?.changes || [];

  // Otro producto, otro paso o un cambio nuevo: se vuelve a revisar desde cero
  useEffect(() => { setDraft({}); setComment(''); setChecks({}); setError(null); }, [product.index, stepId, changes.length]);

  if (!product.videoReady || !product.review) return null;
  const { review } = product;
  const base = `/api/batch/${encodeURIComponent(batchId)}/product/${product.index}`;
  const run = (path, method, body) => { setError(null); return send(`${base}/${path}`, method, body).catch((e) => setError(e.message)); };
  const problem = error || review.error;
  const warning = problem && <div className="aviso rojo">{problem}</div>;

  if (stepId === 'copy') {
    return (
      <>
        {warning}
        {FIELDS.map(([id, label, rows]) => (
          <label key={id}>
            <span className="etiqueta">{label}</span>
            <textarea className="campo" rows={rows} maxLength={id === 'guion_voz' ? 600 : 80} value={draft[id] ?? product.copy?.[id] ?? ''} onChange={(e) => setDraft({ ...draft, [id]: e.target.value })} />
          </label>
        ))}
        <button type="button" className="boton principal" disabled={!!review.busy} onClick={() => run('copy', 'PUT', draft)}>Guardar texto <small>0 llamadas</small></button>
        {review.staleVoice && (
          <div className="aviso amarillo">
            <p>El guion cambió. La voz todavía dice el texto anterior.</p>
            <button type="button" className="boton" disabled={!!review.busy} onClick={() => run('regenerate', 'POST', { target: 'voice' })}>
              {review.busy ? 'Corrigiendo…' : <>Regenerar la voz <small>1 llamada</small></>}
            </button>
          </div>
        )}
        <LastChange changes={changes.filter((c) => c.target === 'copy')} />
      </>
    );
  }

  if (TARGETS[stepId]) {
    const target = TARGETS[stepId];
    const own = changes.filter((c) => c.target === target && (target !== 'image' || c.scene === scene));
    return (
      <>
        {warning}
        {target === 'image' && (
          <div className="opciones">
            {[1, 2, 3].map((n) => <button key={n} type="button" className={n === scene ? 'elegida' : ''} onClick={() => setScene(n)}>Escena {n}</button>)}
          </div>
        )}
        {target === 'clip' && review.staleClip && <div className="aviso amarillo">Cambiaste la escena 3 y el clip se hizo con la imagen anterior.</div>}
        <label>
          <span className="etiqueta">¿Qué corrijo?</span>
          <textarea className="campo" rows={2} maxLength={400} placeholder={HINTS[stepId]} value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
        <button type="button" className="boton principal" disabled={!!review.busy} onClick={() => run('regenerate', 'POST', { target, scene: target === 'image' ? scene : undefined, comment })}>
          {review.busy ? 'Corrigiendo…' : <>Regenerar <small>1 llamada</small></>}
        </button>
        <LastChange changes={own} />
      </>
    );
  }

  if (stepId === 'video') {
    const complete = CHECKS.every(([id]) => checks[id]);
    if (review.approved) {
      return (
        <>
          {warning}
          <a className="boton aprobar" href={product.downloadUrl} download>Exportar video</a>
          <button type="button" className="boton plano" onClick={() => run('approve', 'POST', { approved: false })}>Quitar aprobación</button>
        </>
      );
    }
    return (
      <>
        {warning}
        <div className="comprobar">
          {CHECKS.map(([id, label]) => (
            <label key={id}><input type="checkbox" checked={!!checks[id]} onChange={(e) => setChecks({ ...checks, [id]: e.target.checked })} />{label}</label>
          ))}
        </div>
        {review.staleVoice && <div className="aviso amarillo">El guion cambió: regenera la voz antes de aprobar.</div>}
        <button type="button" className="boton aprobar" disabled={!complete || !!review.busy || review.staleVoice} onClick={() => run('approve', 'POST', { approved: true, checks })}>Aprobar para exportar</button>
      </>
    );
  }
  return null;
}
