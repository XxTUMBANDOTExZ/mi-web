const express = require('express');
const path = require('path');
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.error('Falta la variable DATABASE_URL');
  process.exit(1);
}

const app = express();
const db = new Pool({
  connectionString: process.env.DATABASE_URL
});

app.use(express.json({ limit: '12mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const TIPOS = [
  'Piso', 'Casa', 'Chalet', 'Ático',
  'Local', 'Terreno', 'Garaje'
];

const VIVIENDAS = [
  'Piso', 'Casa', 'Chalet', 'Ático'
];

const ZONAS = [
  'Salón', 'Cocina', 'Dormitorio',
  'Baño', 'Entrada o pasillo',
  'Exterior', 'Otra zona'
];

const texto = (v, max) =>
  String(v ?? '').trim().slice(0, max);

const numero = (v) =>
  v == null || String(v).trim() === ''
    ? -1
    : Number(v);

const idValido = (v) =>
  Number.isInteger(Number(v)) &&
  Number(v) > 0 &&
  Number(v) <= 2147483647;

function usuario(req) {
  const id = req.get('x-usuario') || '';
  return /^[a-z0-9-]{20,40}$/i.test(id)
    ? id
    : null;
}

const ruta = (fn) => (req, res) =>
  fn(req, res).catch((error) => {
    console.error(error.message);

    res.status(500).json({
      error: 'Error del servidor. Inténtalo de nuevo.'
    });
  });

function jpegValido(foto, max) {
  return (
    typeof foto === 'string' &&
    foto.length <= max &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(foto)
  );
}

function faltantes(d, visita) {
  if (!VIVIENDAS.includes(d.tipo)) return [];

  const cantidad = {
    'Salón': 1,
    'Cocina': 1,
    'Entrada o pasillo': 1,
    'Dormitorio': d.habitaciones,
    'Baño': d.banos
  };

  return Object.entries(cantidad)
    .filter(([zona, total]) =>
      visita.filter(e => e.zona === zona).length < total
    )
    .map(([zona]) => zona);
}

app.get('/api/propiedades', ruta(async (req, res) => {
  const { rows } = await db.query(
    `SELECT
      p.id, p.titulo, p.tipo, p.ciudad,
      p.direccion, p.precio, p.metros,
      p.habitaciones, p.banos, p.descripcion,
      p.nombre, p.telefono,
      (p.dueno = $1) AS mia,

      (SELECT COUNT(*)::int
       FROM likes l
       WHERE l.pid = p.id) AS likes,

      EXISTS (
        SELECT 1 FROM likes l
        WHERE l.pid = p.id AND l.uid = $1
      ) AS liked,

      jsonb_array_length(p.galeria) AS extras,

      COALESCE(
        (SELECT jsonb_agg(
          escena->>'nombre' ORDER BY orden
        )
        FROM jsonb_array_elements(p.visita)
        WITH ORDINALITY AS t(escena, orden)),
        '[]'::jsonb
      ) AS escenas

      FROM propiedades p
      ORDER BY p.id DESC`,
    [usuario(req)]
  );

  res.json(rows);
}));

app.get('/api/foto/:id/:n?', ruta(async (req, res) => {
  const n = Number(req.params.n ?? 0);

  if (
    !idValido(req.params.id) ||
    !Number.isInteger(n) ||
    n < 0 ||
    n > 11
  ) {
    return res.sendStatus(404);
  }

  const { rows } = await db.query(
    `SELECT CASE
      WHEN $2::int = 0 THEN foto
      ELSE galeria->>($2::int - 1)
    END AS imagen
    FROM propiedades
    WHERE id = $1`,
    [Number(req.params.id), n]
  );

  const imagen = rows[0]?.imagen;

  if (!imagen) return res.sendStatus(404);

  res.type('image/jpeg').send(
    Buffer.from(imagen.split(',')[1], 'base64')
  );
}));

app.get('/api/visita/:id/:n', ruta(async (req, res) => {
  const n = Number(req.params.n);

  if (
    !idValido(req.params.id) ||
    !Number.isInteger(n) ||
    n < 0 ||
    n > 9
  ) {
    return res.sendStatus(404);
  }

  const { rows } = await db.query(
    `SELECT visita->($2::int)->>'foto' AS imagen
    FROM propiedades
    WHERE id = $1`,
    [Number(req.params.id), n]
  );

  const imagen = rows[0]?.imagen;

  if (!imagen) return res.sendStatus(404);

  res.type('image/jpeg').send(
    Buffer.from(imagen.split(',')[1], 'base64')
  );
}));

app.post('/api/propiedades', ruta(async (req, res) => {
  const uid = usuario(req);
  const b = req.body || {};

  const d = {
    titulo: texto(b.titulo, 80),
    tipo: texto(b.tipo, 20),
    ciudad: texto(b.ciudad, 60),
    direccion: texto(b.direccion, 120),
    descripcion: texto(b.descripcion, 1500),
    nombre: texto(b.nombre, 60),
    telefono: texto(b.telefono, 20),
    precio: numero(b.precio),
    metros: numero(b.metros),
    habitaciones: numero(b.habitaciones),
    banos: numero(b.banos)
  };

  const galeria = b.galeria ?? [];
  const visita = b.visita ?? [];

  const valido =
    uid &&
    d.titulo &&
    d.ciudad &&
    d.direccion &&
    d.descripcion &&
    d.nombre &&
    TIPOS.includes(d.tipo) &&
    /^[+\d ]{9,20}$/.test(d.telefono) &&
    [
      d.precio,
      d.metros,
      d.habitaciones,
      d.banos
    ].every(Number.isInteger) &&
    d.precio > 0 &&
    d.precio < 1e9 &&
    d.metros > 0 &&
    d.metros < 1e6 &&
    d.habitaciones >= 0 &&
    d.habitaciones < 100 &&
    d.banos >= 0 &&
    d.banos < 100 &&
    jpegValido(b.foto, 350000) &&
    Array.isArray(galeria) &&
    galeria.length <= 11 &&
    galeria.every(f => jpegValido(f, 350000)) &&
    Array.isArray(visita) &&
    visita.length <= 10 &&
    visita.every(e =>
      e &&
      ZONAS.includes(e.zona) &&
      typeof e.nombre === 'string' &&
      e.nombre.trim().length > 0 &&
      e.nombre.length <= 60 &&
      jpegValido(e.foto, 780000)
    );

  if (!valido) {
    return res.status(400).json({
      error: 'Revisa los datos y las fotografías.'
    });
  }

  if (visita.length) {
    const faltan = faltantes(d, visita);

    if (visita.length < 2 || faltan.length) {
      return res.status(400).json({
        error: faltan.length
          ? 'Faltan panorámicas de: ' + faltan.join(', ')
          : 'La visita necesita al menos dos panorámicas.'
      });
    }
  }

  const escenas = visita.map(({ zona, nombre, foto }) => ({
    zona,
    nombre: texto(nombre, 60),
    foto
  }));

  const campos = [
    ...Object.keys(d),
    'foto',
    'dueno',
    'galeria',
    'visita'
  ];

  const valores = [
    ...Object.values(d),
    b.foto,
    uid,
    JSON.stringify(galeria),
    JSON.stringify(escenas)
  ];

  const huecos = valores.map((_, i) => '$' + (i + 1));

  await db.query(
    `INSERT INTO propiedades (${campos.join(', ')})
    VALUES (${huecos.join(', ')})`,
    valores
  );

  res.status(201).json({ ok: true });
}));

app.post('/api/propiedades/:id/like', ruta(async (req, res) => {
  const uid = usuario(req);

  if (!uid || !idValido(req.params.id)) {
    return res.sendStatus(400);
  }

  const valores = [Number(req.params.id), uid];

  const borrado = await db.query(
    'DELETE FROM likes WHERE pid = $1 AND uid = $2',
    valores
  );

  if (!borrado.rowCount) {
    await db.query(
      `INSERT INTO likes (pid, uid)
       SELECT id, $2 FROM propiedades
       WHERE id = $1
       ON CONFLICT DO NOTHING`,
      valores
    );
  }

  res.json({ ok: true });
}));

app.delete('/api/propiedades/:id', ruta(async (req, res) => {
  if (!usuario(req) || !idValido(req.params.id)) {
    return res.sendStatus(400);
  }

  const r = await db.query(
    'DELETE FROM propiedades WHERE id = $1 AND dueno = $2',
    [Number(req.params.id), usuario(req)]
  );

  res.sendStatus(r.rowCount ? 204 : 403);
}));

app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Las imágenes ocupan demasiado.'
    });
  }

  if (err.status === 400) {
    return res.status(400).json({
      error: 'Datos incorrectos.'
    });
  }

  next(err);
});

async function iniciar() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS propiedades (
      id SERIAL PRIMARY KEY,
      titulo TEXT,
      tipo TEXT,
      ciudad TEXT,
      direccion TEXT,
      precio INTEGER,
      metros INTEGER,
      habitaciones INTEGER,
      banos INTEGER,
      descripcion TEXT,
      nombre TEXT,
      telefono TEXT,
      foto TEXT,
      dueno TEXT
    );

    CREATE TABLE IF NOT EXISTS likes (
      pid INTEGER REFERENCES propiedades(id) ON DELETE CASCADE,
      uid TEXT,
      PRIMARY KEY (pid, uid)
    );

    ALTER TABLE propiedades
    ADD COLUMN IF NOT EXISTS
    galeria JSONB NOT NULL DEFAULT '[]'::jsonb;

    ALTER TABLE propiedades
    ADD COLUMN IF NOT EXISTS
    visita JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);

  const puerto = process.env.PORT || 3000;

  app.listen(puerto, () => {
    console.log(
      'Eurogestión Revaloriza en el puerto ' + puerto
    );
  });
}

iniciar().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
