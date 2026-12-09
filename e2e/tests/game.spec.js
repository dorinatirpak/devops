/**
 * END-TO-END TESZTEK – a teljes rendszer - Tesztpiramis szint: 4 (csúcs)
 * Típus: End-to-end (E2E) teszt (Playwright, valódi Chromium böngésző)
 * Mit tesztel: a teljes, futó alkalmazást pontosan úgy, ahogy a felhasználó látja:
 * böngésző -> nginx (frontend konténer)
 * -> Express + WebSocket (backend konténer)
 * -> PostgreSQL (db konténer)
 * A valódi Docker konténereket a docker compose indítja; a böngésző a valódi gombokra kattint.
 * Szükséges: a teljes stack fut (az e2e/global-setup.js ezt ellenőrzi először)
 * - CI-ban: automatikusan elindul, ARM64 gépen (ugyanaz a CPU-típus, mint az éles szerveré)
 * - lokálisan: docker compose up -d --build --wait (a repó gyökeréből)
 * Sebesség: ez a leglassabb szint (tesztenként másodpercek, Docker indítással percek), ezért itt csak a két legfontosabb felhasználói útvonalat teszteljük.
 * A részleteket a piramis alsóbb, olcsóbb tesztjei fedik le.
 * Futtatás: cd e2e -> npm test
 */
import { test, expect } from '@playwright/test';

// Minden futáshoz egyedi nevek (pl. "Ada-k3x9qz"), így a tesztek sosem függenek attól,
// mi van már a ranglistán, és sosem ütköznek egymással.
const uid = () => Math.random().toString(36).slice(2, 8);

// Egy játékos megnyitja a kezdőoldalt, beír egy nevet, és megnyomja a "Find Opponent" gombot.
async function findOpponent(page, name) {
  await page.goto('/');
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Find Opponent' }).click();
}

// 1. TESZT – Két ember online meccset játszik
// Ellenőrzi:
// 1. az első játékos vár ("Waiting for a challenger, …")
// 2. amikor a második játékos belép, MINDKÉT böngészőben megjelenik a játéktábla
// 3. a szerver véletlenszerűen osztotta ki az X-et és az O-t; az X-es játékosnál "Your turn" látszik, a másiknál "Waiting for …", és ő nem tud a táblára kattintani
// 4. minden lépés megjelenik a MÁSIK böngészőben (valós időben, WebSocketen)
// 5. öt egy sorban után: X-nél "You win", O-nál "<név> wins"
// 6. az eredményt a szerver mentette a PostgreSQL-be: a győztesnek 1 győzelme van a ranglistán, és megjelenik a Recent Matches alatt
// Ez a fő funkció, a rendszer minden rétegén keresztül tesztelve, beleértve az nginx-en átmenő WebSocket kapcsolatot is.
test('online: two separate browsers are matched and play through the server', async ({ browser }) => {
  // Két elszigetelt böngészőkörnyezet = két különböző ember két eszközön
  // (külön sütik és tároló, mint két különböző számítógép).
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  const nameA = `Ada-${uid()}`;
  const nameB = `Bea-${uid()}`;

  // 1. Az első játékos belép és vár.
  await findOpponent(a, nameA);
  await expect(a.getByRole('status')).toHaveText(`Waiting for a challenger, ${nameA}…`);
  // 2. A második játékos belép -> párba kerülnek.
  await findOpponent(b, nameB);

  await expect(a.getByRole('grid', { name: 'Game board' })).toBeVisible();
  await expect(b.getByRole('grid', { name: 'Game board' })).toBeVisible();

  // 3. A szerver véletlenszerűen választ színt; kiderítjük, ki az X. textContent és nem innerText: a CSS "YOU"-ként mutatja a címkét, a DOM-ban a szöveg "you".
  const aIsX = (await a.getByTestId('chip-X').textContent()).includes('you');
  const [x, o] = aIsX ? [a, b] : [b, a];
  const [xName, oName] = aIsX ? [nameA, nameB] : [nameB, nameA];

  await expect(x.getByRole('status')).toHaveText('Your turn');
  await expect(o.getByRole('status')).toHaveText(`Waiting for ${xName}`);
  await expect(o.getByTestId('cell-0-0')).toBeDisabled(); // O nem léphet soron kívül

  // 4. Négy kör: X a 7. sorban, O a 8. sorban (3-6. oszlop).
  for (let c = 3; c < 7; c++) {
    await x.getByTestId(`cell-7-${c}`).click();
    await expect(o.getByTestId(`cell-7-${c}`)).toHaveText('X'); // a lépés eljutott a másik böngészőbe
    await o.getByTestId(`cell-8-${c}`).click();
    await expect(x.getByTestId(`cell-8-${c}`)).toHaveText('O'); // és vissza is
  }
  // 5. X ötödik jele (7. sor, 7. oszlop) megnyeri a játékot.
  await x.getByTestId('cell-7-7').click();
  await expect(x.getByRole('status')).toHaveText('You win');
  await expect(o.getByRole('status')).toHaveText(`${xName} wins`);

  // 6. A szerver mentette: böngésző -> nginx -> WebSocket -> Express -> PostgreSQL -> felület.
  const row = o.getByRole('row').filter({ hasText: xName }); // a győztes sora a ranglistán
  await expect(row.getByRole('cell').nth(2)).toHaveText('1'); // győzelmek oszlop
  await o.getByRole('button', { name: 'Home' }).click();
  await expect(o.getByText(`${xName} beat ${oName}`)).toBeVisible(); // Recent Matches

  await ctxA.close();
  await ctxB.close();
});

// 2. TESZT – Játék a Neon AI ellen
// Ellenőrzi:
// 1. elindul az AI elleni játék, ellenfélként (O) a "Neon AI"
// 2. a játékos lépése után a státusz: "Neon AI is thinking"
// 3. az AI pontosan EGY jelet tesz le (egy O a táblán)
// 4. ezután újra a játékos következik
// A játék második módja, a valódi, telepített környezetben ellenőrizve.
test('PvE: the AI takes a visible turn and hands it back', async ({ page }) => {
  // 1. Játék indítása az AI ellen.
  await page.goto('/');
  await page.getByLabel('Your name').fill(`Cid-${uid()}`);
  await page.getByRole('button', { name: 'Play vs AI' }).click();
  await expect(page.getByTestId('chip-O')).toHaveText(/Neon AI/);

  // 2. A játékos X-et tesz középre; az AI "gondolkodni" kezd.
  await page.getByTestId('cell-7-7').click();
  await expect(page.getByRole('status')).toHaveText(/Neon AI is thinking/);
  // 3. Pontosan egy O jelenik meg (a Playwright automatikusan vár rá).
  await expect(page.getByRole('gridcell', { name: /: O$/ })).toHaveCount(1);
  // 4. A kör visszakerült a játékoshoz.
  await expect(page.getByRole('status')).toHaveText('Your turn');
});
