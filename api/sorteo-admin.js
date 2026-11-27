// Sorteo Black Friday, administración privada (la usa admin-sorteo.html).
// Todas las peticiones necesitan la contraseña en la cabecera "x-admin-key".
//
// Variables de entorno:
//   ADMIN_PASSWORD  → contraseña de administración (mínimo 10 caracteres). Solo se guarda en Vercel.
//   + las de la base de datos (ver api/_sorteo.js).

const crypto = require('crypto');
const S = require('./_sorteo');

function misma(a, b) {
  const h = v => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

// Barajado de Fisher-Yates con aleatoriedad criptográfica.
function alAzar(lista, cuantos) {
  const a = lista.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, cuantos);
}

const ficha = p => ({ nombre: p.nombre, email: p.email });

module.exports = async (req, res) => {
  if (req.method !== 'POST') return S.responder(res, 405, { ok: false, error: 'metodo_no_permitido' });

  const clave = process.env.ADMIN_PASSWORD || '';
  if (clave.length < 10) return S.responder(res, 503, { ok: false, error: 'falta_contrasena' });
  if (!S.credenciales()) return S.responder(res, 503, { ok: false, error: 'falta_base_de_datos' });

  try {
    const fallos = S.K.limite + 'admin:' + S.huella(req);
    if (Number(await S.redis('GET', fallos)) >= 10) {
      return S.responder(res, 429, { ok: false, error: 'demasiados_intentos' });
    }
    if (!misma(req.headers['x-admin-key'] || '', clave)) {
      await S.contarIntento(fallos, 900);
      return S.responder(res, 401, { ok: false, error: 'contrasena_incorrecta' });
    }

    const b = S.cuerpo(req);
    const config = await S.leerJson(S.K.config);
    const ganadores = await S.leerJson(S.K.ganadores);

    if (b.accion === 'estado') {
      return S.responder(res, 200, {
        ok: true,
        cierre: (config && config.cierre) || null,
        abierto: !ganadores && S.estaAbierto(config),
        ahora: new Date().toISOString(),
        participantes: await S.listaParticipantes(),
        sorteo: ganadores
      });
    }

    if (b.accion === 'config') {
      if (ganadores) return S.responder(res, 409, { ok: false, error: 'ya_sorteado' });
      let cierre = null;
      if (b.ahora === true) {
        cierre = new Date().toISOString();
      } else if (b.cierre) {
        // La fecha llega en hora de Dubái (UTC+4, sin cambio de horario).
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.cierre) || isNaN(Date.parse(b.cierre + ':00+04:00'))) {
          return S.responder(res, 400, { ok: false, error: 'fecha_invalida' });
        }
        cierre = b.cierre + ':00+04:00';
      }
      await S.redis('SET', S.K.config, JSON.stringify({ cierre }));
      return S.responder(res, 200, { ok: true, cierre });
    }

    if (b.accion === 'sortear') {
      if (ganadores) return S.responder(res, 409, { ok: false, error: 'ya_sorteado' });
      if (!config || !config.cierre || S.estaAbierto(config)) {
        return S.responder(res, 409, { ok: false, error: 'aun_abierto' });
      }
      const todos = await S.listaParticipantes();
      if (!todos.length) return S.responder(res, 409, { ok: false, error: 'sin_participantes' });
      const sorteo = {
        fecha: new Date().toISOString(),
        total: todos.length,
        ganadores: alAzar(todos, S.NUM_GANADORES).map(ficha),
        sustituciones: []
      };
      // NX: si dos peticiones llegan a la vez, solo cuenta la primera.
      const guardado = await S.redis('SET', S.K.ganadores, JSON.stringify(sorteo), 'NX');
      if (!guardado) return S.responder(res, 409, { ok: false, error: 'ya_sorteado' });
      return S.responder(res, 200, { ok: true, sorteo });
    }

    if (b.accion === 'sustituir') {
      if (!ganadores) return S.responder(res, 409, { ok: false, error: 'sin_sorteo' });
      const buscada = S.claveEmail(b.email);
      const i = ganadores.ganadores.findIndex(g => S.claveEmail(g.email) === buscada);
      if (i < 0) return S.responder(res, 404, { ok: false, error: 'no_encontrado' });
      const excluidos = new Set(
        ganadores.ganadores.map(g => S.claveEmail(g.email))
          .concat(ganadores.sustituciones.map(x => S.claveEmail(x.sale.email)))
      );
      const candidatos = (await S.listaParticipantes()).filter(p => !excluidos.has(S.claveEmail(p.email)));
      if (!candidatos.length) return S.responder(res, 409, { ok: false, error: 'sin_suplentes' });
      const entra = ficha(alAzar(candidatos, 1)[0]);
      ganadores.sustituciones.push({ fecha: new Date().toISOString(), sale: ganadores.ganadores[i], entra });
      ganadores.ganadores[i] = entra;
      await S.redis('SET', S.K.ganadores, JSON.stringify(ganadores));
      return S.responder(res, 200, { ok: true, sorteo: ganadores });
    }

    if (b.accion === 'anular') {
      if (b.confirmacion !== 'ANULAR') return S.responder(res, 400, { ok: false, error: 'falta_confirmacion' });
      if (ganadores) {
        // Queda constancia de cada sorteo anulado.
        await S.redis('RPUSH', S.K.anulados, JSON.stringify({ anulado: new Date().toISOString(), sorteo: ganadores }));
        await S.redis('DEL', S.K.ganadores);
      }
      return S.responder(res, 200, { ok: true });
    }

    if (b.accion === 'borrar') {
      const buscada = S.claveEmail(b.email);
      if (ganadores && ganadores.ganadores.some(g => S.claveEmail(g.email) === buscada)) {
        return S.responder(res, 409, { ok: false, error: 'es_ganador' });
      }
      await S.redis('HDEL', S.K.participantes, buscada);
      return S.responder(res, 200, { ok: true });
    }

    return S.responder(res, 400, { ok: false, error: 'accion_desconocida' });
  } catch (e) {
    return S.responder(res, 500, { ok: false, error: 'error_interno' });
  }
};
