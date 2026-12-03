const assert = require('node:assert/strict');
const Module = require('node:module');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const lands = [1, 2, 3].map(id => ({ id, nama: `Lahan ${id}`, is_active: false }));
const rows = [];
const password = bcrypt.hashSync('password-uji', 10);
const users = ['petani', 'penyuluh'].map((role, i) => ({ id: i + 1, username: role, password, role }));
const db = {
  from(table) {
    let filters = [], cap = Infinity, insert;
    const q = {
      select() { return q; },
      eq(k, v) { filters.push(r => r[k] === v); return q; },
      gte(k, v) { filters.push(r => String(r[k]) >= String(v)); return q; },
      lte(k, v) { filters.push(r => String(r[k]) <= String(v)); return q; },
      order() { return q; },
      limit(n) { cap = n; return q; },
      insert(values) { insert = values; return q; },
      maybeSingle() { return q.then(r => ({ ...r, data: r.data[0] || null })); },
      then(resolve, reject) {
        if (insert) rows.unshift(...insert);
        const source = insert || (table === 'user' ? users : table === 'lahan' ? lands : rows);
        return Promise.resolve({ data: source.filter(r => filters.every(f => f(r))).slice(0, cap), error: null }).then(resolve, reject);
      }
    };
    return q;
  },
  async rpc(name, { target_id }) {
    assert.equal(name, 'set_lahan_aktif');
    lands.forEach(l => { l.is_active = l.id === target_id; });
    return { error: null };
  }
};
process.env.JWT_SECRET = 'local-test-only-secret';
process.env.API_KEY = 'local-test-key';
const original = Module._load;
Module._load = function(name, ...args) {
  if (name === '@supabase/supabase-js') return { createClient: () => db };
  if (name === 'dotenv') return { config() {} };
  return original.call(this, name, ...args);
};
const app = require('../server');
Module._load = original;
const server = app.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  let checks = 0;
  let ipCounter = 0;
  async function call(path, status, token, method = 'GET', body, device = false) {
    // IP berbeda per request supaya rate limit tidak mengganggu uji perilaku.
    // (trust proxy = 1, jadi Express memakai nilai X-Forwarded-For ini.)
    const forwardedFor = `10.0.0.${++ipCounter}`;
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwardedFor, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(device ? { 'x-api-key': process.env.API_KEY } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(res.status, status, `${method} ${path}`);
    checks++;
    return res.json();
  }
  try {
    const petani = (await call('/api/login', 200, null, 'POST', { username: 'petani', password: 'password-uji' })).token;
    const penyuluh = (await call('/api/login', 200, null, 'POST', { username: 'penyuluh', password: 'password-uji' })).token;
    assert.equal(jwt.decode(petani).role, 'petani');
    await call('/api/lahan', 401);
    const legacy = jwt.sign({ sub: 1 }, process.env.JWT_SECRET);
    await call('/api/lahan', 401, legacy);
    assert.equal((await call('/api/lahan', 200, petani)).data.length, 3);
    const body = { timestamp: new Date().toISOString(), ph: 6, temperature: 28, moisture: 50, nitrogen: 10, phosphorus: 20, potassium: 30, ec: 1, classification: 'Sedang', recommendation: 'Uji' };
    await call('/api/soil', 400, null, 'POST', body, true);
    await call('/api/lahan/1/aktif', 403, penyuluh, 'PUT');
    await call('/api/lahan/99/aktif', 404, petani, 'PUT');
    await call('/api/lahan/1/aktif', 200, petani, 'PUT');
    await call('/api/soil', 201, null, 'POST', body, true);
    // Kiriman ulang dengan payload identik kini dikenali sebagai duplikat (200).
    await call('/api/soil', 200, null, 'POST', body, true);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].land_id, 1);
    const farmer = await call('/api/soil?limit=200', 200, petani);
    assert.equal(farmer.data.length, 1);
    assert.deepEqual(Object.keys(farmer.data[0]).sort(), [
      'classification', 'ec', 'moisture', 'nitrogen', 'ph',
      'phosphorus', 'potassium', 'recommendation', 'temperature'
    ]);
    assert.equal(farmer.data[0].nitrogen, 10);
    assert.equal(farmer.data[0].temperature, 28);
    assert.equal(farmer.data[0].timestamp, undefined);
    assert.equal(farmer.data[0].data_source, undefined);
    const full = await call('/api/soil?land_id=1', 200, penyuluh);
    assert.equal(full.data.length, 1);
    assert.equal(full.data[0].nitrogen, 10);
    assert.equal(full.data[0].data_source, 'online');
    assert.equal((await call('/api/soil?land_id=3', 200, penyuluh)).data.length, 0);
    assert.equal(lands[0].is_active, true);
    await call('/api/soil', 400, penyuluh);
    await call('/api/soil?land_id=99', 404, penyuluh);
    await call('/api/lahan/2/aktif', 200, petani, 'PUT');
    await call('/api/soil', 201, null, 'POST', body, true);
    assert.equal(rows[0].land_id, 2);

    // data_source: validasi, default online untuk perangkat lama, dan anti-duplikat.
    // Timestamp digeser ke menit lampau supaya tidak bertabrakan dengan menit kiriman sebelumnya.
    const menitLampau = (n) => new Date(Date.now() - n * 60000).toISOString();
    const source = { ...body, timestamp: menitLampau(5), data_source: 'online' };
    await call('/api/soil', 201, null, 'POST', source, true);
    assert.equal(rows[0].data_source, 'online');
    const before = rows.length;
    const ulang = await call('/api/soil', 200, null, 'POST', source, true);
    assert.equal(ulang.message, 'Data sudah tersimpan');
    assert.equal(rows.length, before);
    // Milidetik berbeda = pengukuran baru, walau nilai sensor identik dan menitnya sama.
    const geser = (ms) => ({ ...source, timestamp: new Date(Date.parse(source.timestamp) + ms).toISOString() });
    await call('/api/soil', 201, null, 'POST', geser(1000), true);
    assert.equal(rows.length, before + 1);
    await call('/api/soil', 201, null, 'POST', geser(15000), true);
    assert.equal(rows.length, before + 2);
    // Milidetik sama persis = kiriman ulang, tidak disimpan lagi.
    await call('/api/soil', 200, null, 'POST', geser(15000), true);
    assert.equal(rows.length, before + 2);
    const legacySource = { ...body, timestamp: menitLampau(6) };
    await call('/api/soil', 201, null, 'POST', legacySource, true);
    assert.equal(rows[0].data_source, 'online');
    await call('/api/soil', 201, null, 'POST', { ...legacySource, data_source: 'sync' }, true);
    assert.equal(rows[0].data_source, 'sync');
    await call('/api/soil', 400, null, 'POST', { ...body, timestamp: menitLampau(7), data_source: 'manual' }, true);
    await call('/api/soil', 401, null, 'POST', body);
    await call('/api/soil', 400, null, 'POST', { ...body, ph: '6' }, true);
    console.log(`${checks} HTTP checks passed (database stub; no live database writes).`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally { server.close(); }
});
