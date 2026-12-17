import React from 'react';

/**
 * Ficha de un producto en proceso. Se coloca debajo de la casilla del paso en el que está;
 * cuando el producto avanza, cambia de posición y el CSS la desliza hasta la casilla siguiente.
 */
function TokenNode({ data }) {
  const { index, nombre, detail, selected } = data;
  return (
    <div className={`flow-token ${selected ? 'selected' : ''}`} title={`#${index + 1} ${nombre}${detail ? ` · ${detail}` : ''}`}>
      <span className="spinner-small" />
      <span className="flow-token-index">#{index + 1}</span>
      <span className="flow-token-name">{nombre}</span>
      {detail && <span className="flow-token-detail">{detail}</span>}
    </div>
  );
}

export default TokenNode;
