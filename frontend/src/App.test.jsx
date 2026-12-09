/**
 * KOMPONENSTESZTEK – a React alkalmazás - Tesztpiramis szint: 2
 * Típus: Komponensteszt (Vitest + React Testing Library + user-event)
 * Mit tesztel: frontend/src/App.jsx és az általa megjelenített képernyők (kezdőképernyő, párosítás,
 * online játék, AI elleni játék). Az alkalmazás egy szimulált böngészőben
 * (jsdom) fut, és úgy használjuk, ahogy egy ember tenné: gépelünk, kattintunk,
 * és azt olvassuk, ami a képernyőn van - nem közvetlenül hívunk függvényeket.
 * Hamisítványok: a teljes backend:
 * - a mockFetch() előre elkészített adatokkal válaszol a REST hívásokra (/api/health, /api/leaderboard, /api/matches)
 * - a FakeSocket helyettesíti a WebSocketet; a TESZT játssza a párosító szerver szerepét, és ő dönti el, mit "mond"
 *  Futtatás: cd frontend -> npm test
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import App, { AI_NAME } from './App';

// Ál REST backend: minden fetch() hívás előre elkészített választ kap,
// így a tesztek sosem függenek egy futó API-tól. Visszaadja a mockot, így a teszt ellenőrizheti, milyen kéréseket küldött az app.
function mockFetch({ leaderboard = [], matches = [] } = {}) {
  const fetchMock = vi.fn(async (url, options = {}) => {
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (url === '/api/health') return json({ status: 'ok', version: 'abcdef1234' });
    if (url === '/api/leaderboard') return json(leaderboard);
    if (url.startsWith('/api/matches') && options.method === 'POST') return json({ id: 1 }, 201);
    if (url.startsWith('/api/matches')) return json(matches);
    return json({ error: 'not found' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// Ál WebSocket: a böngésző WebSocket osztályát helyettesíti.
// ws.sent: minden, amit az app a "szervernek" küldött
// ws.receive(msg): a teszt úgy tesz, mintha a szerver ezt az üzenetet küldte volna az appnak
class FakeSocket {
  static OPEN = 1;
  static all = []; // minden socket, amit az app megnyitott, így a teszt meg tudja számolni őket
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    FakeSocket.all.push(this);
    // Mint egy valódi socket, egy pillanattal később "kapcsolódik".
    queueMicrotask(() => {
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
    });
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  /** Szerver -> böngésző */
  receive(msg) {
    act(() => this.onmessage?.({ data: JSON.stringify(msg) }));
  }
}
const lastSocket = () => FakeSocket.all.at(-1);

// Minden teszt tisztán indul: nincsenek socketek, az ál WebSocket be van állítva,
// utána pedig a hamisítványokat és a böngésző tárolóját töröljük.
beforeEach(() => {
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

// Beír egy nevet a "Your name" mezőbe, ahogy egy felhasználó tenné.
async function enterName(user, name) {
  const input = screen.getByLabelText('Your name');
  await user.clear(input);
  if (name) await user.type(input, name);
}

describe('<App /> (react-testing-library)', () => {
  // 1. TESZT – Valódi név kötelező (validáció)
  // Ellenőrzi:
  // 1. üres névvel a "Find Opponent" gombra kattintva megjelenik: "Enter a name"
  // 2. általános névvel ("Player X") a "Play vs AI" gombra kattintva megjelenik: "Pick something more personal"
  // 3. egyik esetben SEM nyílik kapcsolat a párosító szerverhez
  // 4. nem jelenik meg játéktábla - a játékos a kezdőképernyőn marad
  it('requires a real name before matchmaking or an AI game can start', async () => {
    mockFetch();
    const user = userEvent.setup();
    render(<App />);

    // 1. Üres név + "Find Opponent".
    await user.click(screen.getByRole('button', { name: 'Find Opponent' }));
    // A hibaüzenet a beviteli mezőhöz van kötve (akadálymentes leírás), így a képernyőolvasók is felolvassák.
    expect(screen.getByLabelText('Your name')).toHaveAccessibleDescription('Enter a name');

    // 2. Általános név + "Play vs AI".
    await enterName(user, 'Player X');
    await user.click(screen.getByRole('button', { name: 'Play vs AI' }));
    expect(screen.getByLabelText('Your name')).toHaveAccessibleDescription('Pick something more personal');

    expect(FakeSocket.all).toHaveLength(0); // 3. nem nyílt WebSocket
    expect(screen.queryByRole('grid')).not.toBeInTheDocument(); // 4. nincs tábla
  });

  // 2. TESZT – Egy online játék lépésről lépésre (összetett állapotváltozások)
  // A teszt játssza a szerver szerepét, és végigvisz egy teljes online játékot.
  // Ellenőrzi:
  // 1. a "Find Opponent" WebSocketet nyit a /api/ws címre, és elküldi a {join, name} üzenetet
  // 2. "queued" -> a képernyőn: "Waiting for a challenger, Jane Doe…"
  // 3. "start" -> megjelenik a tábla, "Your turn", Jane Doe mellett "you" jelölés
  // 4. egy cellára kattintás csak ELKÜLDI a lépést; a cella üres marad, amíg a szerver meg nem erősíti (a szerver a játékvezető, nem a böngésző)
  // 5. a szerver megerősíti -> megjelenik az X, "Waiting for Bob", a tábla zárolva
  // 6. megérkezik az ellenfél lépése -> újra "Your turn", a tábla feloldva
  // 7. "end" -> "Bob wins", a nyerő vonal ki van emelve
  // 8. "saved" -> a ranglista újratöltődik
  // 9. a böngésző SOSEM küldi el maga az online eredményt (biztonsági szabály)
  it('matches you with a real opponent and plays the moves the server confirms', async () => {
    const fetchMock = mockFetch();
    const user = userEvent.setup();
    render(<App />);

    // 1. Belépés az online várakozósorba.
    await enterName(user, 'Jane Doe');
    await user.click(screen.getByRole('button', { name: 'Find Opponent' }));
    const ws = lastSocket();
    expect(ws.url).toMatch(/^ws:\/\/.+\/api\/ws$/); // a párosító végpont
    await waitFor(() => expect(ws.sent).toEqual([{ type: 'join', name: 'Jane Doe' }]));
    // 2. Szerver: "sorban állsz".
    ws.receive({ type: 'queued', name: 'Jane Doe' });
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for a challenger, Jane Doe…');

    // 3. Szerver: "Bobbal kerültél párba, te vagy az X".
    ws.receive({ type: 'start', gameId: 1, you: 'X', players: { X: 'Jane Doe', O: 'Bob' } });
    expect(screen.getByRole('status')).toHaveTextContent('Your turn');
    expect(screen.getByTestId('chip-X')).toHaveTextContent(/Jane Doe\s*you/);

    // 4. A kattintás csak kérés a szerver felé; a jel akkor jelenik meg, amikor a szerver megerősíti.
    await user.click(screen.getByTestId('cell-7-7'));
    expect(ws.sent.at(-1)).toEqual({ type: 'move', index: 112 }); // 7. sor, 7. oszlop = 112-es index
    expect(screen.getByTestId('cell-7-7')).toHaveTextContent(''); // még üres

    // 5. A szerver megerősíti a lépést; most Bob következik.
    ws.receive({ type: 'move', index: 112, mark: 'X', next: 'O' });
    expect(screen.getByTestId('cell-7-7')).toHaveTextContent('X');
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for Bob');
    expect(screen.getByTestId('cell-0-0')).toBeDisabled(); // nem te következel

    // 6. Megérkezik Bob lépése; újra Jane Doe következik.
    ws.receive({ type: 'move', index: 0, mark: 'O', next: 'X' });
    expect(screen.getByRole('status')).toHaveTextContent('Your turn');
    expect(screen.getByTestId('cell-0-1')).toBeEnabled();

    // 7. Szerver: vége a játéknak, Bob nyert a 0-4. cellákkal.
    ws.receive({ type: 'end', winner: 'O', line: [0, 1, 2, 3, 4], reason: 'five' });
    expect(screen.getByRole('status')).toHaveTextContent('Bob wins');
    expect(screen.getByTestId('cell-0-0')).toHaveClass('cell--win'); // kiemelve

    // 8. Az online játékokat a szerver menti; a böngésző csak frissíti a ranglistát.
    const lbCalls = () => fetchMock.mock.calls.filter(([u]) => u === '/api/leaderboard').length;
    const before = lbCalls();
    ws.receive({ type: 'saved' });
    await waitFor(() => expect(lbCalls()).toBeGreaterThan(before));
    // 9. Biztonsági szabály: a böngésző sosem küld online eredményt az API-nak.
    expect(fetchMock).not.toHaveBeenCalledWith('/api/matches', expect.objectContaining({ method: 'POST' }));
  });

  // 3. TESZT – "Foglalt név" hiba és a név adatvédelme
  // Ellenőrzi:
  // 1. ha a szerver elutasítja a nevet, az üzenet figyelmeztetésként (alert) jelenik meg
  // 2. a "Back" gomb visszavisz a kezdőképernyőre, a név kitöltve marad, így a játékosnak csak módosítania kell (erre a látogatásra memóriában tárolva)
  // 3. a nevet NEM menti az eszközre, így újratöltés után (vagy a következő embernek egy közös gépen) a mező üresen indul;
  // az app régebbi verzióiból megmaradt nevet törli
  // 4. egy friss oldalbetöltés üres névmezővel indul
  it('explains when the name is already playing online, without storing the name', async () => {
    mockFetch();
    localStorage.setItem('neon-requiem:name', 'Old Name'); // egy régebbi verzióból maradt itt
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    await enterName(user, 'Jane Doe');
    await user.click(screen.getByRole('button', { name: 'Find Opponent' }));
    // Szerver: valaki Jane Doe néven már online van.
    lastSocket().receive({ type: 'error', code: 'name_taken', message: 'Jane Doe is already playing online' });
    expect(screen.getByRole('alert')).toHaveTextContent('Jane Doe is already playing online'); // 1.

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Your name')).toHaveValue('Jane Doe'); // 2.

    expect(localStorage.length).toBe(0); // 3. semmi sincs eltárolva, a régi név eltűnt

    unmount(); // 4. "újratöltés": az app újranyitása az elejéről
    render(<App />);
    expect(screen.getByLabelText('Your name')).toHaveValue('');
  });

  // 4. TESZT – A kör láthatóan átkerül az AI-hoz (állapotváltozás + időzítés)
  // Az AI azonnal kiszámolja a lépését, ezért az app szándékosan ~0,9 mp-et vár, hogy az átadás követhető legyen, ne csak egy villanás.
  // Ellenőrzi:
  // 1. az AI elleni játék "Neon AI"-jal mint O-val és "Your turn" felirattal indul
  // 2. közvetlenül a lépésed után: "Neon AI is thinking", a tábla elhalványul (board--waiting), és nem tudsz kattintani
  // 3. a szünet után pontosan az AI jele jelenik meg, utolsó lépésként jelölve (cell--last gyűrű)
  // 4. ezután újra "Your turn", és a tábla aktív
  it('hands the turn to the AI visibly, then back to you', async () => {
    mockFetch();
    const user = userEvent.setup();
    render(<App />);
    await enterName(user, 'Jane Doe');
    await user.click(screen.getByRole('button', { name: 'Play vs AI' }));

    // 1. Elindult a játék az AI ellen.
    expect(screen.getByTestId('chip-O')).toHaveTextContent(AI_NAME);
    expect(screen.getByRole('status')).toHaveTextContent('Your turn');

    // 2. A te lépésed -> az AI "gondolkodik", a tábla zárolva.
    await user.click(screen.getByTestId('cell-7-7'));
    expect(screen.getByRole('status')).toHaveTextContent(`${AI_NAME} is thinking`);
    expect(screen.getByRole('grid')).toHaveClass('board--waiting');
    expect(screen.getByTestId('cell-0-0')).toBeDisabled();

    // 3. Vár (legfeljebb 3 mp-ig), amíg megjelenik az AI O-ja; rajta van az "utolsó lépés" gyűrű.
    expect(await screen.findByRole('gridcell', { name: /: O$/ }, { timeout: 3000 })).toHaveClass('cell--last');
    // 4. A kör visszakerült hozzád.
    expect(screen.getByRole('status')).toHaveTextContent('Your turn');
    expect(screen.getByRole('grid')).not.toHaveClass('board--waiting');
  });
});
