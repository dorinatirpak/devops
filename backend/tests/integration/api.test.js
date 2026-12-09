/**
 * INTEGRÁCIÓS TESZTEK – REST API + PostgreSQL - Tesztpiramis szint: 3
 * Típus: Integrációs teszt (Vitest + Supertest)
 * Mit tesztel: a backend/src/app.js (Express útvonalak), a backend/src/validation.js
 * és a backend/src/db.js (SQL lekérdezések) EGYÜTTMŰKÖDÉSÉT egy valódi PostgreSQL adatbázissal.
 * POST /api/matches - egy befejezett AI elleni játék mentése
 * GET  /api/leaderboard  - győzelmek/vereségek/döntetlenek játékosonként (SQL)
 * A Supertest valódi HTTP kéréseket küld az Express appnak, az adatok pedig ténylegesen a PostgreSQL-be kerülnek.
 * Szükséges: egy eldobható PostgreSQL adatbázis (lásd testDb.js)
 * - CI-ban: a GitHub automatikusan elindít egyet (service container)
 * - lokálisan: docker run ... postgres:16-alpine (README, 5. fejezet)
 *  Futtatás: cd backend -> npm run test:integration
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createTestPool, prepareTestDb } from './testDb.js';

const pool = createTestPool(); // kapcsolat a teszt-adatbázishoz
const app = createApp({ pool, version: 'test' }); // a valódi Express app

// Egyszer, az összes teszt előtt: létrehozza a "matches" táblát (vagy érthetően jelzi, hogy hiányzik a teszt-adatbázis).
beforeAll(async () => {
  await prepareTestDb(pool);
});
// MINDEN teszt előtt: kiüríti a táblát, így a tesztek sosem függenek egymástól.
beforeEach(async () => {
  await pool.query('TRUNCATE matches RESTART IDENTITY');
});
// Az összes teszt után: lezárja az adatbázis-kapcsolatot.
afterAll(async () => {
  await pool.end();
});

describe('Amoba API + PostgreSQL (integration)', () => {
  // 1. TESZT – Eredmények mentése és a ranglista felépítése (üzleti logika, SQL)
  // Ellenőrzi:
  // 1. a POST /api/matches elment egy AI elleni játékot, és 201 Created választ ad a tárolt sorral (1-es id-t kapott, tehát tényleg az adatbázisban van)
  // 2. a ranglista SQL MINDKÉT oldalnak számolja a győzelmeket, vereségeket és döntetleneket
  // 3. a "Jane Doe" és a "jane doe" EGY játékosnak számít (kis- és nagybetű nem számít)
  // 4. a sorrend helyes: elöl a legtöbb győzelem
  // Unit tesztekkel az SQL nem ellenőrizhető; csak egy valódi adatbázis bizonyítja, hogy működik.
  it('stores AI games and builds the leaderboard from them, merging names case-insensitively', async () => {
    // Segédfüggvény: elküld egy AI elleni játék eredményt (O mindig a Neon AI).
    const post = (m) => request(app).post('/api/matches').send({ playerO: 'Neon AI', mode: 'pve', ...m });
    const created = await post({ playerX: 'Jane Doe', winner: 'X', moves: 9 }); // Jane Doe nyer
    expect(created.status).toBe(201); // 1. létrejött
    expect(created.body).toMatchObject({ id: 1, playerX: 'Jane Doe', playerO: 'Neon AI', winner: 'X' });
    await post({ playerX: 'jane doe', winner: 'X', moves: 11 }); // kisbetűs "jane doe" újra nyer
    await post({ playerX: 'Jane Doe', winner: 'draw', moves: 225 }); // döntetlen tele táblán

    const board = await request(app).get('/api/leaderboard');
    // 2-4. Játékosonként egy sor, "Jane Doe" + "jane doe" összevonva: 2 győzelem, 1 döntetlen, 3 játék.
    expect(board.body).toEqual([
      { name: 'Jane Doe', wins: 2, losses: 0, draws: 1, games: 3 },
      { name: 'Neon AI', wins: 0, losses: 2, draws: 1, games: 3 },
    ]);
  });

  // 2. TESZT – A hamisított vagy érvénytelen eredményeket elutasítja (biztonsági szabály)
  // Öt rossz eredményt küld az API-nak. Mindegyiket 400 Bad Request válasszal és hibalistával kell elutasítania, és SEMMI sem mentődhet el.
  // 1. online (PvP) eredmény a böngészőből - az online játékokat csak a szerver menti, így a böngésző nem tud online győzelmeket kitalálni
  // 2. általános név ("Player X")
  // 3. ember, aki az AI-nak adja ki magát ("Neon AI")
  // 4. lehetetlen lépésszám (a táblán csak 225 cella van)
  // 5. üres / értelmetlen adat
  // Végül: közvetlenül az adatbázist ellenőrzi - még mindig üresnek kell lennie.
  it('rejects forged or invalid results and stores nothing', async () => {
    const forged = [
      { playerX: 'Alice', playerO: 'Bob', mode: 'pvp', winner: 'X', moves: 9 }, // 1. a PvP-t csak a szerver rögzíti
      { playerX: 'Player X', mode: 'pve', winner: 'X', moves: 9 }, // 2. általános név
      { playerX: 'Neon AI', mode: 'pve', winner: 'X', moves: 9 }, // 3. az AI megszemélyesítése
      { playerX: 'Jane Doe', mode: 'pve', winner: 'X', moves: 500 }, // 4. lehetetlen lépésszám
      { playerX: '', mode: 'x' }, // 5. szemét adat
    ];
    for (const body of forged) {
      const res = await request(app).post('/api/matches').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400); // elutasítva
      expect(res.body.errors.length).toBeGreaterThan(0); // indoklással
    }
    // Semmi sem mentődött el.
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM matches');
    expect(rows[0].n).toBe(0);
  });
});
