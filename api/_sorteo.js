// Utilidades compartidas del Sorteo Black Friday.
// No es una ruta: Vercel ignora los archivos de /api que empiezan por "_".
//
// Base de datos: Redis de Upstash (Vercel → Storage). La integración crea sola las variables
// KV_REST_API_URL y KV_REST_API_TOKEN. Los datos solo se leen desde el servidor.

const crypto = require('crypto');

const K = {
  participantes: 'lamina:bf26:participantes', // hash: clave de email → ficha (impide duplicados)
  config: 'lamina:bf26:config',
  ganadores: 'lamina:bf26:ganadores',
  anulados: 'lamina:bf26:anulados',
  limite: 'lamina:bf26:limite:'
};

const VERSION_BASES = '2026-11-27';
const NUM_GANADORES = 3;

function credenciales() {
  const env = process.env;
  const nombres = ['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL']
    .concat(Object.keys(env).filter(n => /(_REST_API_URL|_REDIS_REST_URL)$/.test(n)));
  for (const n of nombres) {
    const url = env[n], token = env[n.replace(/_URL$/, '_TOKEN')];
    if (url && token) return { url: url.replace(/\/+$/, ''), token };
  }
  return null;
}

async function redis(...cmd) {
  const c = credenciales();
  if (!c) throw new Error('sin_base_de_datos');
  const r = await fetch(c.url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd.map(String))
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('error_base_de_datos');
  return j.result;
}

async function leerJson(clave) {
  const v = await redis('GET', clave);
  return v ? JSON.parse(v) : null;
}

async function listaParticipantes() {
  const r = (await redis('HGETALL', K.participantes)) || [];
  const valores = Array.isArray(r) ? r.filter((_, i) => i % 2 === 1) : Object.values(r);
  return valores
    .map(v => (typeof v === 'string' ? JSON.parse(v) : v))
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
}

// Mismo buzón = misma participación: sin mayúsculas, sin "+etiqueta" y, en Gmail, sin puntos.
function claveEmail(email) {
  const partes = String(email || '').trim().toLowerCase().split('@');
  let usuario = (partes[0] || '').split('+')[0];
  let dominio = partes[1] || '';
  if (dominio === 'googlemail.com') dominio = 'gmail.com';
  if (dominio === 'gmail.com') usuario = usuario.replace(/\./g, '');
  return usuario + '@' + dominio;
}

function emailValido(email) {
  return email.length <= 160 && /^[^@\s<>()",;:\\]+@[^@\s<>()",;:\\]+\.[a-zA-Z]{2,}$/.test(email);
}

// Clave anónima por visitante para limitar intentos (no se guarda la IP).
function huella(req) {
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'sin-ip';
  const sal = (credenciales() || {}).token || '';
  return crypto.createHash('sha256').update(ip + sal).digest('hex').slice(0, 24);
}

async function contarIntento(clave, segundos) {
  const n = await redis('INCR', clave);
  if (Number(n) === 1) await redis('EXPIRE', clave, segundos);
  return Number(n);
}

function estaAbierto(config) {
  return !!(config && config.cierre && Date.now() < Date.parse(config.cierre));
}

function cuerpo(req) {
  let b = req.body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (e) { b = {}; }
  }
  return b || {};
}

function responder(res, codigo, datos) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(codigo).json(datos);
}

module.exports = {
  K, VERSION_BASES, NUM_GANADORES, credenciales, redis, leerJson, listaParticipantes,
  claveEmail, emailValido, huella, contarIntento, estaAbierto, cuerpo, responder
};
