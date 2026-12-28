import fs from 'fs';

/**
 * Precios de lista en USD, tomados de una factura de ModelArk de diciembre de 2026.
 * No descuentan los recursos de prueba de la cuenta: el tope se calcula como si se pagara todo.
 */
const PRICE = {
  textIn: 0.00025 / 1000,   // por token de entrada
  textOut: 0.002 / 1000,    // por token de salida
  voice: 0.15 / 60000,      // por milisegundo de audio
  image: 0.035,             // por imagen generada
  imageInput: 0.008,        // por imagen de referencia
  video: 0.001 / 1000       // por token de video
};
const CLIP_TOKENS = 247000; // un clip de 5 s a 1080p

/** Antes de llamar se cuenta por lo alto; al terminar se ajusta con lo que diga la API. */
export const estimate = {
  text: (maxTokens) => 4000 * PRICE.textIn + maxTokens * PRICE.textOut,
  voice: (chars) => Math.max(8000, chars * 90) * PRICE.voice,
  image: (withReference) => PRICE.image + (withReference ? PRICE.imageInput : 0),
  clip: () => CLIP_TOKENS * PRICE.video
};
export const actual = {
  text: (tokensIn, tokensOut) => tokensIn * PRICE.textIn + tokensOut * PRICE.textOut,
  voice: (ms) => ms * PRICE.voice,
  clip: (tokens) => tokens * PRICE.video
};

const round = (n) => Math.round(n * 1e6) / 1e6;
const usd = (n) => `${n.toFixed(2).replace('.', ',')} USD`;

export class BudgetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BudgetError';
  }
}

/**
 * Tope de gasto de toda la app: suma los lotes y las correcciones, y se guarda en disco.
 * Cada llamada se anota antes de hacerla, así que un cierre a mitad no deja gasto sin contar.
 */
export class Budget {
  constructor(file, limit) {
    this.file = file;
    this.limit = limit;
  }

  /** Lo gastado. Si el archivo está dañado no se adivina: se bloquean las llamadas. */
  spent() {
    if (!fs.existsSync(this.file)) return 0;
    let value;
    try { value = JSON.parse(fs.readFileSync(this.file, 'utf8')).usd; } catch { /* se trata abajo */ }
    if (!Number.isFinite(value) || value < 0) throw new BudgetError(`No puedo leer el gasto acumulado en ${this.file}: no se hacen más llamadas`);
    return value;
  }

  _add(amount) {
    const total = round(Math.max(0, this.spent() + amount));
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ usd: total, nota: 'Estimado a precio de lista', actualizado: new Date().toISOString() }, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** Lanza BudgetError si esta cantidad no cabe en lo que queda (sin contar lo ya comprometido). */
  check(amount, what = 'La siguiente llamada', committed = 0) {
    const spent = this.spent();
    if (spent + committed + amount > this.limit + 1e-9) {
      const using = committed ? ` y faltan ${usd(committed)} de los videos en curso` : '';
      throw new BudgetError(`Tope de gasto: van ${usd(spent)} de ${usd(this.limit)} a precio de lista${using}. ${what} (${usd(amount)}) lo pasaría`);
    }
  }

  /** Anota una llamada antes de hacerla. Devuelve cómo ajustarla después. */
  reserve(amount) {
    this.check(amount);
    this._add(amount);
    const charge = {
      usd: round(amount),
      settle: (real) => { this._add(real - charge.usd); charge.usd = round(real); }
    };
    return charge;
  }

  adjust(amount) { this._add(amount); }

  toPublic() {
    try { return { spent: this.spent(), limit: this.limit }; } catch (e) { return { spent: null, limit: this.limit, error: e.message }; }
  }
}

/** MAX_SPEND_USD del .env; sin valor o con uno inválido, 3 USD. */
export function spendLimit(value = process.env.MAX_SPEND_USD) {
  const n = Number(String(value ?? '').trim().replace(',', '.') || NaN);
  return Number.isFinite(n) && n >= 0 ? n : 3;
}
