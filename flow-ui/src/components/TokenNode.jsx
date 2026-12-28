import React from 'react';

/** Ficha de un producto en proceso: el CSS la desliza de una casilla a la siguiente. */
export default function TokenNode({ data }) {
  const { nombre, detail, selected } = data;
  return (
    <div className={`ficha ${selected ? 'elegida' : ''}`}>
      <span>{nombre}</span>
      {detail && <em>{detail}</em>}
    </div>
  );
}
