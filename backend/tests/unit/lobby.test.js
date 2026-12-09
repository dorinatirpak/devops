/**
 * UNIT TESZTEK – online párosítás - Tesztpiramis szint: 1 (alap)

 * Típus: Unit teszt (Vitest)
 * Mit tesztel: a Lobby osztályt, az online játékok szerveroldali "játékvezetőjét". Ez
 * - sorba állítja és párba rendezi a játékosokat (matchmaking)
 *  - egy névvel csak egy helyet enged
 *  - minden lépést ellenőriz (lépéssorrend, szabad cella, létező cella)
 *  - eldönti a győztest, és kéri a meccs mentését
 *  - kezeli a kilépő játékosokat (feladás)
 *  Hamisítványok: - a hálózat. Valódi WebSocket helyett a conn() egy ál-"kapcsolatot" hoz létre, amely egyszerűen eltárol minden üzenetet, amit a Lobby küld neki.
 *    Az adatbázisba mentés (onFinish) egy kém (spy) függvény.
 *  Futtatás: cd backend -> npm test
 */

import { describe, it, expect, vi } from 'vitest';
import { Lobby } from '../../src/lobby.js';

// Ál-kapcsolat: a c.messages gyűjt mindent, amit a Lobby küld;
// a c.last('start') az adott típusú legutolsó üzenetet adja vissza.
const conn = () => {
  const c = { messages: [], send: (m) => c.messages.push(m) };
  c.last = (type) => [...c.messages].reverse().find((m) => m.type === type);
  return c;
};
// Megvárja, hogy az aszinkron munka (a meccs mentése) befejeződjön, mielőtt ellenőrizzük az eredményt.
const flush = () => new Promise((r) => setTimeout(r, 0));

// Több teszt által használt rövidítés: létrehoz egy Lobbyt és két összepárosított játékost.
// A random() = 0 kiszámíthatóvá teszi a színválasztást: az első játékos kapja az X-et.
// Az onFinish egy kém (vi.fn), így ellenőrizhetjük, mi kerülne az adatbázisba.
function pairUp(onFinish = vi.fn()) {
  const lobby = new Lobby({ onFinish, random: () => 0 });
  const a = conn();
  const b = conn();
  lobby.join(a, 'Alice'); // a = X
  lobby.join(b, 'Bob'); // b = O
  return { lobby, a, b, onFinish };
}

describe('Lobby matchmaking (unit)', () => {
  // 1. TESZT – Párosítás (üzleti logika)
  // Ellenőrzi:
  // 1. az első játékos bekerül a várakozósorba, és a név körüli szóközök levágódnak
  // 2. egyedül álló játékost NEM párosít senkivel
  // 3. amikor belép egy második játékos, a kettőt összepárosítja
  // 4. mindkét játékos megtudja a saját jelét (X/O) és mindkét nevet
  // 5. a lobby statisztikája 0 várakozót és 2 játszót mutat
  it('queues the first player and pairs them with the next one', () => {
    const lobby = new Lobby({ random: () => 0 });
    const a = conn();
    lobby.join(a, '  Alice '); // szándékosan extra szóközökkel
    expect(a.last('queued')).toEqual({ type: 'queued', name: 'Alice' }); // 1. sorban van, a név megtisztítva
    expect(a.last('start')).toBeUndefined(); // 2. egyedül van -> még nincs játék

    const b = conn();
    lobby.join(b, 'Bob'); // 3. megérkezik a második játékos
    const players = { X: 'Alice', O: 'Bob' };
    expect(a.last('start')).toMatchObject({ you: 'X', players }); // 4. Alice az X
    expect(b.last('start')).toMatchObject({ you: 'O', players }); // Bob az O
    expect(lobby.stats).toEqual({ waiting: 0, playing: 2 }); // 5. senki sem várakozik
  });

  // 2. TESZT – Egy név = egy hely (biztonsági szabály)
  // Ellenőrzi:
  // 1. a már sorban álló nevet elutasítja, más kis- és nagybetűkkel írva is ("Alice" vs. "alice")
  // 2. a két kapcsolatot NEM párosítja egymással -> nem lehet önmagad ellen játszani
  // 3. az általános neveket, pl. "Player X", elutasítja (különböző embereket vonnának össze egy ranglista-sorba)
  // 4. miután az első játékos kilép a keresésből, a név újra használható
  it('gives one seat per name, so nobody can play against themselves', () => {
    const lobby = new Lobby();
    const a = conn();
    const b = conn();
    lobby.join(a, 'Alice');
    lobby.join(b, 'alice'); // ugyanaz a személy, más írásmóddal
    expect(b.last('error')).toMatchObject({ code: 'name_taken' }); // 1. elutasítva
    expect(a.last('start')).toBeUndefined(); // 2. nem indult játék

    lobby.join(b, 'Player X'); // az általános nevek összevonnák a ranglista sorait
    expect(b.last('error')).toMatchObject({ code: 'bad_name' }); // 3. elutasítva

    lobby.leave(a); // az első játékos megszakítja a keresést
    lobby.join(b, 'Alice');
    expect(b.last('queued')).toBeDefined(); // 4. a név újra szabad
  });

  // 3. TESZT – A szerver minden lépést ellenőriz (biztonsági szabály)
  // Ellenőrzi:
  // 1. O nem léphet elsőként (mindig X kezd) -> "Not your turn"
  // 2. X érvényes lépését az ellenfél is megkapja, azzal együtt, hogy ki következik
  // 3. foglalt cellára nem lehet lépni -> "Cell already taken"
  // 4. nem létező cellára nem lehet lépni -> "No such cell"
  // A böngészőben nem lehet megbízni. Még egy módosított kliens sem tud csalni, mert a szerver minden lépést ellenőriz.
  it('rejects moves out of turn, on taken cells and off the board', () => {
    const { lobby, a, b } = pairUp();
    lobby.move(b, 0); // O próbál elsőként lépni
    expect(b.last('error')).toMatchObject({ code: 'bad_move', message: 'Not your turn' }); // 1.

    lobby.move(a, 0); // X a bal felső cellára lép
    expect(b.last('move')).toEqual({ type: 'move', index: 0, mark: 'X', next: 'O' }); // 2. O is látja
    lobby.move(b, 0); // O ugyanarra a cellára próbál lépni
    expect(b.last('error')).toMatchObject({ message: 'Cell already taken' }); // 3.
    lobby.move(b, 999); // a táblán csak 0-224 cellák vannak
    expect(b.last('error')).toMatchObject({ message: 'No such cell' }); // 4.
  });

  // 4. TESZT – A szerver dönti el a győztest (üzleti logika + állapotváltozás)
  // Ellenőrzi:
  // 1. öt X egy sorban után MINDKÉT játékos ugyanazt az "end" üzenetet kapja a győztessel, a nyerő cellákkal és az okkal
  // 2. a meccset a helyes adatokkal adja át mentésre (nevek, "pvp" mód, győztes, lépések száma)
  // 3. mindkét játékos értesítést kap, hogy a meccs mentve lett
  // 4. mindkét játékos felszabadul: senki sem várakozik és senki sem játszik
  // 5. a játék vége után több lépést nem fogad el
  it('decides the winner on the server, records the match and frees both players', async () => {
    const { lobby, a, b, onFinish } = pairUp();
    for (let c = 0; c < 4; c++) {
      lobby.move(a, c); // X a 0. sorban: 0, 1, 2, 3. cella
      lobby.move(b, 15 + c); // O az 1. sorban: 15, 16, 17, 18. cella
    }
    lobby.move(a, 4); // X kirakja az ötöst: 0-4. cella

    const end = { type: 'end', winner: 'X', line: [0, 1, 2, 3, 4], reason: 'five' };
    expect(a.last('end')).toEqual(end); // 1. a győztes értesül...
    expect(b.last('end')).toEqual(end); // ...és a vesztes is
    // 2. Összesen 9 lépés: X 5-öt, O 4-et lépett.
    expect(onFinish).toHaveBeenCalledWith({ playerX: 'Alice', playerO: 'Bob', mode: 'pvp', winner: 'X', moves: 9 });
    await flush();
    expect(a.last('saved')).toBeDefined(); // 3. "a meccsed mentve lett"
    expect(lobby.stats).toEqual({ waiting: 0, playing: 0 }); // 4. mindketten felszabadultak

    lobby.move(b, 50); // a játéknak vége: nincs több lépés
    expect(b.last('error')).toMatchObject({ code: 'bad_move' }); // 5.
  });

  // 5. TESZT – Kilépés egy játékból (határeset)
  // Ellenőrzi:
  // 1. kilépés az első lépés ELŐTT: az ellenfél értesül, de a játék NEM mentődik (pl. véletlen kapcsolatszakadás közvetlenül a párosítás után)
  // 2. kilépés egy lépés UTÁN: vereségnek számít (feladás), az ellenfél nyer, és az eredmény MENTŐDIK - így a dühös kilépés nem segít
  it('counts leaving a running game as a loss, but not before the first move', () => {
    const early = pairUp();
    early.lobby.leave(early.b); // O kilép, mielőtt bárki lépett volna
    expect(early.a.last('end')).toMatchObject({ winner: 'X', reason: 'forfeit' }); // 1. X értesül
    expect(early.onFinish).not.toHaveBeenCalled(); // de semmi sem mentődik

    const late = pairUp();
    late.lobby.move(late.a, 112); // X lép egyet (a tábla közepére)
    late.lobby.leave(late.a); // aztán X kilép
    expect(late.b.last('end')).toMatchObject({ winner: 'O', reason: 'forfeit' }); // 2. O nyer
    expect(late.onFinish).toHaveBeenCalledWith(expect.objectContaining({ winner: 'O', moves: 1 })); // és mentődik
  });
});
