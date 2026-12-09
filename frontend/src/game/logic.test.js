/**
 * UNIT TESZTEK – játékszabályok - Tesztpiramis szint: 1 (alap)

 * Típus: Unit teszt (Vitest)
 * Mit tesztel: frontend/src/game/logic.js – a tiszta (mellékhatás nélküli) játékfüggvények
 *  - checkWinner(): van-e öt egy sorban a táblán?
 *  - isDraw(): tele van-e a tábla győztes nélkül?
 *  - chooseAiMove(): hová lép a Neon AI?
 * Futtatás: cd frontend  ->  npm test
 *
 * Ezek a játék szabályai.
 */
import { describe, it, expect } from 'vitest';
import { SIZE, createBoard, checkWinner, isDraw, chooseAiMove } from './logic';

// Segédfüggvények teszt-táblák felépítéséhez.
// A tábla egy lapos tömb, 15 x 15 = 225 cellával.
const at = (r, c) => r * SIZE + c;
const place = (cells, player, board = createBoard()) => {
  cells.forEach(([r, c]) => (board[at(r, c)] = player));
  return board;
};

describe('game rules (unit)', () => {

  // 1. TESZT – Győzelem és döntetlen felismerése
  // Ellenőrzi:
  // 1. öt X vízszintesen egy sorban -> X nyer, és visszakapjuk az 5 nyerő cellát
  // 2. öt O átlósan -> O nyer
  // 3. négy egy sorban -> senki sem nyer (határeset)
  // 4. öt cella, amely a tömbben egymás után van, de a tábla KÖVETKEZŐ sorában folytatódik
  // -> NEM vonal, senki sem nyer (határeset)
  // 5. tele tábla öt egy sorban nélkül -> döntetlen
  // 6. olyan tábla, amelyen van győztes -> nem döntetlen

  it('only a real line of five wins; a full board without one is a draw', () => {
    // 1. Vízszintes ötös: 7. sor, 3-7. oszlop.
    const row = place([[7, 3], [7, 4], [7, 5], [7, 6], [7, 7]], 'X');
    // Az eredménynek meg kell neveznie a győztest ÉS fel kell sorolnia a nyerő cellákat (a felület kiemeli őket).
    expect(checkWinner(row)).toEqual({ winner: 'X', line: [at(7, 3), at(7, 4), at(7, 5), at(7, 6), at(7, 7)] });
    // 2. Mellékátlós ötös (jobb felsőtől bal alsóig) O-nak.
    expect(checkWinner(place([[0, 4], [1, 3], [2, 2], [3, 1], [4, 0]], 'O'))?.winner).toBe('O');

    // 3. Határeset: a négy egy sorban nem elég.
    expect(checkWinner(place([[0, 0], [0, 1], [0, 2], [0, 3]], 'X'))).toBeNull();
    // 4. Határeset: a 0. sor vége (12-14. oszlop) + az 1. sor eleje (0-1. oszlop).
    // A tömbben ez 5 egymást követő index, de a táblán nem alkot vonalat.
    expect(checkWinner(place([[0, 12], [0, 13], [0, 14], [1, 0], [1, 1]], 'X'))).toBeNull();

    // 5. Teljesen tele tábla olyan mintával, amelyben egyik irányban sincs 2-nél több azonos jel egymás mellett
    // -> döntetlennek kell lennie.
    const full = createBoard().map((_, i) => ((Math.floor((i % SIZE) / 2) + Math.floor(i / SIZE)) % 2 ? 'O' : 'X'));
    expect(isDraw(full)).toBe(true);
    // 6. Az a tábla, amelyen van győztes (és üres cellák), nem döntetlen.
    expect(isDraw(row)).toBe(false);
  });

  // 2. TESZT – Az AI prioritásai
  // Ellenőrzi:
  // 1. ha az AI-nak (O) is van négy egy sorban ÉS az embernek (X) is, az AI a SAJÁT ötösét fejezi be (a győzelem előbbre való a blokkolásnál)
  // 2. ha csak az ember fenyeget ötössel, az AI blokkolja a két vég egyikét

  it('the AI takes its own win first, otherwise blocks an open four', () => {
    // 1. O-nak négy van a 3. sorban, X-nek négy a 9. sorban.
    const both = place([[3, 3], [3, 4], [3, 5], [3, 6]], 'O');
    place([[9, 3], [9, 4], [9, 5], [9, 6]], 'X', both);
    // Az AI-nak a saját vonala valamelyik végére kell lépnie (3. sor, 2. vagy 7. oszlop), és nyernie.
    expect([at(3, 2), at(3, 7)]).toContain(chooseAiMove(both, 'O'));

    // 2. X-nek nyitott átlós négyese van (5,5)-(8,8); O-nak nincs semmije.
    const threat = place([[5, 5], [6, 6], [7, 7], [8, 8]], 'X');
    // Az AI-nak blokkolnia kell az átló egyik végét: (4,4) vagy (9,9).
    expect([at(4, 4), at(9, 9)]).toContain(chooseAiMove(threat, 'O'));
  });
});
