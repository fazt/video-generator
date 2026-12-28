/**
 * Normaliza números y unidades a palabras para TTS
 * Convierte: 30h → 30 horas, mAh, W, ml, cm, °C, USB-C, etc.
 */

export function normalizeForTTS(text) {
  if (!text) return text;
  
  let normalized = text;

  // Nota: las unidades de una sola letra (s, m, g, l) son sensibles a mayúsculas
  // para no convertir "5G", "4G" (redes) o "5M" (millones) en gramos/metros.

  // Unidades de tiempo
  normalized = normalized.replace(/(\d+)\s*hrs?\b/gi, '$1 horas');
  normalized = normalized.replace(/(\d+)\s*h\b/gi, '$1 horas');
  normalized = normalized.replace(/(\d+)\s*mins?\b/gi, '$1 minutos');
  normalized = normalized.replace(/(\d+)\s*sec\b/gi, '$1 segundos');
  normalized = normalized.replace(/(\d+)\s*s\b/g, '$1 segundos');

  // Batería y energía
  normalized = normalized.replace(/(\d+)\s*mAh\b/gi, '$1 miliamperios hora');
  normalized = normalized.replace(/(\d+)\s*Wh\b/gi, '$1 vatios hora');
  normalized = normalized.replace(/(\d+)\s*kW\b/gi, '$1 kilovatios');
  normalized = normalized.replace(/(\d+)\s*W\b/gi, '$1 vatios');

  // Volumen
  normalized = normalized.replace(/(\d+)\s*ml\b/gi, '$1 mililitros');
  normalized = normalized.replace(/(\d+)\s*[lL]\b/g, '$1 litros');

  // Longitud
  normalized = normalized.replace(/(\d+)\s*cm\b/gi, '$1 centímetros');
  normalized = normalized.replace(/(\d+)\s*mm\b/gi, '$1 milímetros');
  normalized = normalized.replace(/(\d+)\s*km\b/gi, '$1 kilómetros');
  normalized = normalized.replace(/(\d+)\s*m\b/g, '$1 metros');

  // Peso
  normalized = normalized.replace(/(\d+)\s*kg\b/gi, '$1 kilogramos');
  normalized = normalized.replace(/(\d+)\s*mg\b/gi, '$1 miligramos');
  normalized = normalized.replace(/(\d+)\s*g\b/g, '$1 gramos');
  
  // Temperatura
  normalized = normalized.replace(/(\d+)\s*°C\b/gi, '$1 grados Celsius');
  normalized = normalized.replace(/(\d+)\s*°F\b/gi, '$1 grados Fahrenheit');
  normalized = normalized.replace(/(\d+)\s*ºC\b/gi, '$1 grados Celsius');
  normalized = normalized.replace(/(\d+)\s*ºF\b/gi, '$1 grados Fahrenheit');
  
  // Conectores
  normalized = normalized.replace(/USB-C/gi, 'USB tipo C');
  normalized = normalized.replace(/USB-A/gi, 'USB tipo A');
  normalized = normalized.replace(/USB\s*-\s*C/gi, 'USB tipo C');
  
  // Almacenamiento
  normalized = normalized.replace(/(\d+)\s*GB\b/gi, '$1 gigabytes');
  normalized = normalized.replace(/(\d+)\s*TB\b/gi, '$1 terabytes');
  normalized = normalized.replace(/(\d+)\s*MB\b/gi, '$1 megabytes');
  normalized = normalized.replace(/(\d+)\s*KB\b/gi, '$1 kilobytes');
  
  // Velocidad de datos
  normalized = normalized.replace(/(\d+)\s*Gbps\b/gi, '$1 gigabits por segundo');
  normalized = normalized.replace(/(\d+)\s*Mbps\b/gi, '$1 megabits por segundo');
  normalized = normalized.replace(/(\d+)\s*Ghz\b/gi, '$1 gigahercios');
  normalized = normalized.replace(/(\d+)\s*Mhz\b/gi, '$1 megahercios');
  
  // Pantalla
  normalized = normalized.replace(/(\d+)\s*Hz\b/gi, '$1 hercios');
  normalized = normalized.replace(/(\d+)\s*(?:"|''|”|″)/g, '$1 pulgadas');
  
  // Precios: "$12.90", "USD 12.90", "12.90 USD" o "12.90 dólares" → "12 dólares con 90 centavos"
  normalized = normalized.replace(/(?:US)?\$\s*(\d+(?:[.,]\d+)?)(?:\s*(?:USD|d[oó]lares))?/gi, '$1 dólares');
  normalized = normalized.replace(/\bUSD\s*(\d+(?:[.,]\d+)?)/g, '$1 dólares');
  normalized = normalized.replace(/(\d)\s*USD\b/g, '$1 dólares');
  normalized = normalized.replace(/(\d+)[.,](\d{2})\s*d[oó]lares/gi, (_, whole, cents) =>
    Number(cents) ? `${whole} dólares con ${Number(cents)} centavos` : `${whole} dólares`);
  normalized = normalized.replace(/€(\d+(\.\d+)?)/g, '$1 euros');
  normalized = normalized.replace(/(\d+(\.\d+)?)\s*€/g, '$1 euros');
  
  // Porcentajes
  normalized = normalized.replace(/(\d+)\s*%/g, '$1 por ciento');
  
  // Ordinales en inglés (1st, 2nd, 21st...) → solo el número
  normalized = normalized.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, '$1');

  return normalized.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Parte un texto largo en líneas para que entre en pantalla
 * Máximo de caracteres por línea para videos verticales 1080x1920
 */
export function wrapText(text, maxCharsPerLine = 35) {
  if (!text) return [];
  
  const words = text.split(/\s+/);
  const lines = [];
  let currentLine = '';
  
  for (const word of words) {
    const testLine = currentLine ? currentLine + ' ' + word : word;
    
    if (testLine.length > maxCharsPerLine && currentLine) {
      lines.push(currentLine.trim());
      currentLine = word;
    } else {
      currentLine = testLine;
    }
  }
  
  if (currentLine) {
    lines.push(currentLine.trim());
  }
  
  return lines;
}

export default {
  normalizeForTTS,
  wrapText
};
