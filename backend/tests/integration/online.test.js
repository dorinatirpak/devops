/**
 * INTEGRÁCIÓS TESZT – online játék WebSocketen keresztül - Tesztpiramis szint: 3
 * Típus: Integrációs teszt (Vitest + a "ws" WebSocket kliens + Supertest)
 * Mit tesztel: az online játék részeinek EGYÜTTMŰKÖDÉSÉT:
 * backend/src/ws.js - a WebSocket végpont (/api/ws)
 * backend/src/lobby.js - párosítás és a játékszabályok
 * backend/src/db.js - az eredmény mentése PostgreSQL-be
 * A unit tesztek a Lobbyt önmagában, ál-kapcsolatokkal ellenőrzik; ez a teszt valódi HTTP szervert, valódi WebSocket kapcsolatokat és valódi adatbázist használ.
 * (A random() rögzített, így mindig az első játékos az X.)
 * Szükséges: egy eldobható PostgreSQL adatbázis (lásd testDb.js)
 * Futtatás: cd backend -> npm run test:integration
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import { createApp } from '../../src/app.js';
import { insertMatch } from '../../src/db.js';
import { createTestPool, prepareTestDb } from './testDb.js';
import { Lobby } from '../../src/lobby.js';
import { attachLobby, WS_PATH } from '../../src/ws.js';

const pool = createTestPool(); // kapcsolat a teszt-adatbázishoz
// A valódi Lobby, amely a befejezett játékokat a valódi adatbázisba menti.
const lobby = new Lobby({ onFinish: (m) => insertMatch(pool, m), random: () => 0 });
const app = createApp({ pool, lobby, version: 'test' });
let server;
let wss;
let url;

// Egyszer: létrehozza a táblát, elindítja a HTTP szervert egy szabad porton (0 = bármelyik),
// hozzácsatolja a WebSocket végpontot, és megjegyzi a címét.
beforeAll(async () => {
  await prepareTestDb(pool);
  server = app.listen(0);
  ({ wss } = attachLobby(server, { pool, lobby }));
  url = `ws://127.0.0.1:${server.address().port}${WS_PATH}`;
});
// Minden teszt előtt: kiüríti a matches táblát.
beforeEach(async () => {
  await pool.query('TRUNCATE matches RESTART IDENTITY');
});
// A végén: lezár minden kapcsolatot, a szervert és az adatbázist.
afterAll(async () => {
  // Védett: ha az adatbázis elérhetetlen volt, a szerver el sem indult.
  for (const ws of wss?.clients ?? []) ws.terminate();
  wss?.close();
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});

/**
 * Egy kis teszt-kliens = egy játékos böngészőjének kapcsolata.
 * send(msg) - üzenetet küld a szervernek
 * next(type, match) - megvárja a következő ilyen típusú üzenetet a szervertől (opcionálisan olyat, amely egy feltételnek is megfelel)
 * Mindkét játékos megkap minden lépést, ezért a teszt egy KONKRÉT lépésre vár (cellaindex alapján), nem csak "bármilyen lépésre".
 */
async function client() {
  const ws = new WebSocket(url);
  const inbox = []; // üzenetek, amelyek megérkeztek, mielőtt bárki várt volna rájuk
  const waiters = []; // tesztek, amelyek éppen egy üzenetre várnak
  const fits = (w, msg) => w.type === msg.type && w.match(msg);
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    const i = waiters.findIndex((w) => fits(w, msg));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    else inbox.push(msg);
  });
  await new Promise((r) => ws.once('open', r)); // vár, amíg kapcsolódik
  return {
    send: (m) => ws.send(JSON.stringify(m)),
    next: (type, match = () => true) => {
      const i = inbox.findIndex((m) => fits({ type, match }, m));
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((resolve) => waiters.push({ type, match, resolve }));
    },
    close: () => ws.close(),
  };
}

describe('Online matchmaking over WebSocket (integration)', () => {
  // 1. TESZT – Egy teljes online játék valódi hálózaton és adatbázison keresztül
  // Ellenőrzi:
  // 1. Alice valódi WebSocketen belép, és sorba kerül; a /api/lobby REST végpont 1 várakozó játékost mutat (a WebSocket és a REST közös állapotot használ)
  // 2. Bob belép -> párba kerülnek: Alice az X, Bob az O
  // 3. felváltva lépnek; minden lépés eljut a MÁSIK játékoshoz
  // 4. Alice kirakja az ötöst -> Bob megkapja: "X nyer (öt egy sorban)"
  // 5. a szerver megerősíti, hogy a meccs mentve lett
  // 6. a GET /api/matches visszaolvassa a PostgreSQL-ből a helyes adatokkal (nevek, "pvp" mód, X győztes, 9 lépés)
  it('pairs two players, plays the game on the server and stores the result', async () => {
    const a = await client(); // Alice kapcsolata
    const b = await client(); // Bob kapcsolata

    // 1. Alice belép és vár.
    a.send({ type: 'join', name: 'Alice' });
    await a.next('queued');
    expect((await request(app).get('/api/lobby')).body).toEqual({ waiting: 1, playing: 0 });

    // 2. Bob belép -> indul a játék.
    b.send({ type: 'join', name: 'Bob' });
    expect(await a.next('start')).toMatchObject({ you: 'X', players: { X: 'Alice', O: 'Bob' } });
    expect(await b.next('start')).toMatchObject({ you: 'O' });

    // 3. Négy kör: Alice (X) a 0. sorban, Bob (O) az 1. sorban.
    // Minden lépés után megvárja, amíg a MÁSIK játékos megkapta.
    for (let c = 0; c < 4; c++) {
      a.send({ type: 'move', index: c });
      await b.next('move', (m) => m.index === c);
      b.send({ type: 'move', index: 15 + c });
      await a.next('move', (m) => m.index === 15 + c);
    }
    // 4. Alice ötödik X-e (4-es cella) befejezi a vonalat.
    a.send({ type: 'move', index: 4 });
    expect(await b.next('end')).toMatchObject({ winner: 'X', reason: 'five' });
    // 5. A szerver beírta az eredményt az adatbázisba.
    await a.next('saved');

    // 6. Visszaolvasás a REST API-n keresztül (a PostgreSQL-ből).
    const { body } = await request(app).get('/api/matches');
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ playerX: 'Alice', playerO: 'Bob', mode: 'pvp', winner: 'X', moves: 9 });
    a.close();
    b.close();
  });
});
