// Sorteo Black Friday, parte pública.
//   GET  → estado del sorteo (abierto/cerrado y fecha de cierre). No devuelve ningún dato personal.
//   POST → inscripción. El plazo y los duplicados se comprueban aquí, en el servidor.
//
// Variables de entorno: las de la base de datos (ver api/_sorteo.js).

const S = require('./_sorteo');

module.exports = async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return S.responder(res, 405, { ok: false, error: 'metodo_no_permitido' });
  }

  try {
    if (!S.credenciales()) {
      if (req.method === 'GET') return S.responder(res, 200, { ok: true, listo: false, abierto: false });
      return S.responder(res, 503, { ok: false, error: 'no_disponible' });
    }

    if (req.method === 'GET') {
      const config = await S.leerJson(S.K.config);
      const sorteado = Number(await S.redis('EXISTS', S.K.ganadores)) === 1;
      return S.responder(res, 200, {
        ok: true,
        listo: !!(config && config.cierre),
        abierto: !sorteado && S.estaAbierto(config),
        sorteado,
        cierre: (config && config.cierre) || null,
        ahora: new Date().toISOString()
      });
    }

    const b = S.cuerpo(req);
    // Campo trampa invisible: si viene relleno es un robot. Se responde "ok" sin guardar nada.
    if (b.web) return S.responder(res, 200, { ok: true });

    const nombre = String(b.nombre || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    const email = String(b.email || '').trim().toLowerCase();
    if (nombre.length < 2 || nombre.length > 80) return S.responder(res, 400, { ok: false, error: 'nombre_invalido' });
    if (!S.emailValido(email)) return S.responder(res, 400, { ok: false, error: 'email_invalido' });
    if (b.acepta !== true) return S.responder(res, 400, { ok: false, error: 'faltan_bases' });

    const intentos = await S.contarIntento(S.K.limite + 'alta:' + S.huella(req), 600);
    if (intentos > 10) return S.responder(res, 429, { ok: false, error: 'demasiados_intentos' });

    const config = await S.leerJson(S.K.config);
    const sorteado = Number(await S.redis('EXISTS', S.K.ganadores)) === 1;
    if (sorteado || !S.estaAbierto(config)) return S.responder(res, 403, { ok: false, error: 'cerrado' });

    // HSETNX solo escribe si ese email no existía: una participación por correo.
    // La respuesta es la misma en ambos casos para no revelar quién está inscrito.
    await S.redis('HSETNX', S.K.participantes, S.claveEmail(email), JSON.stringify({
      nombre,
      email,
      fecha: new Date().toISOString(),
      bases: S.VERSION_BASES,
      comercial: b.comercial === true
    }));
    return S.responder(res, 200, { ok: true });
  } catch (e) {
    return S.responder(res, 500, { ok: false, error: 'error_interno' });
  }
};
