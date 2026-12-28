const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.error('Falta la variable DATABASE_URL');
  process.exit(1);
}

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.use(express.json({ limit: '3mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const TIPOS = ['Piso', 'Casa', 'Chalet', 'Ático', 'Local', 'Terreno', 'Garaje'];

// Identificador anónimo de cada navegador
const usuario = (req) => {
  const id = req.get('x-usuario') || '';
  return /^[a-z0-9-]{20,40}$/i.test(id) ? id : null;
};

// Envuelve las rutas para que un error no tumbe el servidor
const ruta = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: 'Error del servidor. Inténtalo de nuevo.' });
  });

app.get('/api/propiedades', ruta(async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.id, p.titulo, p.tipo, p.ciudad, p.direccion, p.precio, p.metros,
            p.habitaciones, p.banos, p.descripcion, p.nombre, p.telefono,
            (p.dueno = $1) AS mia,
            (SELECT COUNT(*)::int FROM likes l WHERE l.pid = p.id) AS likes,
            EXISTS (SELECT 1 FROM likes l WHERE l.pid = p.id AND l.uid = $1) AS liked
       FROM propiedades p
      ORDER BY p.id DESC`,
    [usuario(req)]
  );
  res.json(rows);
}));

app.get('/api/foto/:id', ruta(async (req, res) => {
  const { rows } = await db.query(
    'SELECT foto FROM propiedades WHERE id = $1',
    [Number(req.params.id) || 0]
  );
  if (!rows[0]) return res.sendStatus(404);
  res.type('image/jpeg').send(Buffer.from(rows[0].foto.split(',')[1], 'base64'));
}));

app.post('/api/propiedades', ruta(async (req, res) => {
  const uid = usuario(req);
  const b = req.body || {};
  const texto = (v, max) => String(v ?? '').trim().slice(0, max);
  const d = {
    titulo: texto(b.titulo, 80),
    tipo: texto(b.tipo, 20),
    ciudad: texto(b.ciudad, 60),
    direccion: texto(b.direccion, 120),
    descripcion: texto(b.descripcion, 1500),
    nombre: texto(b.nombre, 60),
    telefono: texto(b.telefono, 20),
    precio: Math.round(Number(b.precio)),
    metros: Math.round(Number(b.metros)),
    habitaciones: Math.round(Number(b.habitaciones)),
    banos: Math.round(Number(b.banos))
  };
  const valido =
    uid &&
    d.titulo && d.ciudad && d.direccion && d.descripcion && d.nombre &&
    TIPOS.includes(d.tipo) &&
    /^[+\d ]{9,20}$/.test(d.telefono) &&
    d.precio > 0 && d.precio < 1e9 &&
    d.metros > 0 && d.metros < 1e6 &&
    b.habitaciones !== '' && d.habitaciones >= 0 && d.habitaciones < 100 &&
    b.banos !== '' && d.banos >= 0 && d.banos < 100 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.foto || '');

  if (!valido) {
    return res.status(400).json({ error: 'Revisa los datos: todos son obligatorios.' });
  }

  const campos = [...Object.keys(d), 'foto', 'dueno'];
  const valores = [...Object.values(d), b.foto, uid];
  const huecos = valores.map((_, i) => '$' + (i + 1));
  await db.query(
    `INSERT INTO propiedades (${campos}) VALUES (${huecos})`,
    valores
  );
  res.status(201).json({ ok: true });
}));

app.post('/api/propiedades/:id/like', ruta(async (req, res) => {
  const uid = usuario(req);
  if (!uid) return res.sendStatus(400);
  const datos = [Number(req.params.id) || 0, uid];
  const borrado = await db.query('DELETE FROM likes WHERE pid = $1 AND uid = $2', datos);
  if (!borrado.rowCount) {
    await db.query(
      `INSERT INTO likes (pid, uid)
       SELECT id, $2 FROM propiedades WHERE id = $1
       ON CONFLICT DO NOTHING`,
      datos
    );
  }
  res.json({ ok: true });
}));

app.delete('/api/propiedades/:id', ruta(async (req, res) => {
  const r = await db.query(
    'DELETE FROM propiedades WHERE id = $1 AND dueno = $2',
    [Number(req.params.id) || 0, usuario(req)]
  );
  res.sendStatus(r.rowCount ? 204 : 403);
}));

async function iniciar() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS propiedades (
      id SERIAL PRIMARY KEY,
      titulo TEXT, tipo TEXT, ciudad TEXT, direccion TEXT,
      precio INTEGER, metros INTEGER, habitaciones INTEGER, banos INTEGER,
      descripcion TEXT, nombre TEXT, telefono TEXT,
      foto TEXT, dueno TEXT
    );
    CREATE TABLE IF NOT EXISTS likes (
      pid INTEGER REFERENCES propiedades(id) ON DELETE CASCADE,
      uid TEXT,
      PRIMARY KEY (pid, uid)
    );
  `);
  const puerto = process.env.PORT || 3000;
  app.listen(puerto, () => console.log('Melon en el puerto ' + puerto));
}

iniciar().catch((e) => {
  console.error(e);
  process.exit(1);
});
