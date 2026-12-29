// Watch parties with other people using the service at the same time, and what happens to a party over an evening: two
// people hosting on one server, someone joining late on a slow line, the next episode (picked by anyone, followed by
// browsers, TVs and phone remotes), a paused party, two TVs of one profile, and a party that is full.
import { expect, test, type Page } from '@playwright/test';
import { codeOf, home, partyHomes, SHORT, showBar, tvCommands, tvEvent, tvHome, video } from './support/party';

const { HOMES } = partyHomes(4351);

/** what the party looks like from this page */
const party = (p: Page) =>
  p.evaluate(() => {
    const h = (window as unknown as { __evsiuParty?: { current: { status: string; members: { name: string }[]; code: string | null; lines: { text: string }[] } } }).__evsiuParty;
    return { status: h?.current.status ?? 'off', members: h?.current.members.length ?? 0, code: h?.current.code ?? '', lines: (h?.current.lines ?? []).map((l) => l.text) };
  });
/** Watch party on a title page: returns the invite's code */
async function hostFrom(p: Page, title: string): Promise<string> {
  await p.goto(title);
  await p.getByTestId('title-party').click();
  await expect(p.getByTestId('party-invite-sheet')).toHaveAttribute('data-link', SHORT, { timeout: 30_000 });
  await expect.poll(async () => (await video(p))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.3);
  return codeOf((await p.getByTestId('party-invite-sheet').getAttribute('data-link')) ?? '');
}
async function joinWith(p: Page, code: string) {
  await p.goto(`/together/join#${code}`);
  await p.getByTestId('party-join-go').click();
  await expect(p).toHaveURL(/\/play\//, { timeout: 15_000 });
}
const episode = (p: Page) => new URL(p.url()).searchParams.get('episode');

test('joining late on a slow line: the newcomer comes to the party, nobody in it is moved or paused', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await home(browser, HOMES[0]);
  const b = await home(browser, HOMES[1]);
  const code = await hostFrom(a, '/title/movie/m-meridian');
  await a.evaluate(() => {
    const w = window as unknown as { __evsiuPlayer: { video: HTMLVideoElement }; __back: number; __pauses: number };
    const v = w.__evsiuPlayer.video;
    v.currentTime = 20;
    w.__back = 0;
    w.__pauses = 0;
    let top = 20;
    v.addEventListener('timeupdate', () => {
      w.__back = Math.max(w.__back, top - v.currentTime);
      top = Math.max(top, v.currentTime);
    });
    v.addEventListener('pause', () => w.__pauses++);
  });
  // B's film takes 4 s to come (a slow line): its picture starts long after the party told it where to be
  await b.route(/\.(mp4|webm|m3u8|ts|m4s)(\?|$)/, async (r) => {
    await new Promise((ok) => setTimeout(ok, 4000));
    await r.continue().catch(() => undefined);
  });
  await joinWith(b, code);
  await expect.poll(async () => (await video(b))?.t ?? 0, { timeout: 40_000 }).toBeGreaterThan(20);
  await expect.poll(async () => (await video(b))?.paused, { timeout: 20_000 }).toBe(false);
  await a.waitForTimeout(3000);
  const [va, vb] = [await video(a), await video(b)];
  expect(Math.abs(va!.t - vb!.t)).toBeLessThan(2.5);
  const moved = await a.evaluate(() => ({ back: (window as unknown as { __back: number }).__back, note: document.querySelector('[data-testid="party-notes"]')?.textContent ?? '' }));
  expect(moved.back, 'the party went back for the newcomer').toBeLessThan(1);
  expect(moved.note).not.toContain('pressed play');
});

test('a newcomer who presses Pause just as their film appears: everyone pauses, the press is not lost', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await home(browser, HOMES[0]);
  const b = await home(browser, HOMES[1]);
  const code = await hostFrom(a, '/title/movie/m-meridian');
  // the press lands in the very moment the first picture comes (28 Dec 2026: the player going to the party's spot undid it)
  await b.addInitScript(() => {
    let done = false;
    document.addEventListener(
      'playing',
      (ev) => {
        const btn = document.querySelector<HTMLElement>('[data-testid="vp-playpause"]');
        if (done || !btn || !location.pathname.startsWith('/play/') || (ev.target as HTMLVideoElement).muted) return;
        done = true;
        (window as unknown as { __pressed: boolean }).__pressed = true;
        btn.click();
      },
      true,
    );
  });
  await joinWith(b, code);
  await expect.poll(() => b.evaluate(() => !!(window as unknown as { __pressed?: boolean }).__pressed), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await video(a))?.paused, { timeout: 10_000 }).toBe(true);
  await b.waitForTimeout(5000); // (longer than the time between two words from the one keeping time)
  expect([(await video(a))?.paused, (await video(b))?.paused]).toEqual([true, true]);
  // and Play from the same person brings both back
  await showBar(b);
  await b.getByTestId('vp-playpause').click();
  await expect.poll(async () => [(await video(a))?.paused, (await video(b))?.paused], { timeout: 10_000 }).toEqual([false, false]);
});

test('a pause that arrives while a jump is still landing holds: the play that was waiting for the jump is called off', async ({ browser }) => {
  const a = await home(browser, HOMES[0]);
  await hostFrom(a, '/title/movie/m-meridian');
  // what the party tells this player when one person jumps and plays while another pauses, all in one moment
  await a.evaluate(() => {
    const p = (window as unknown as { __evsiuParty: { player: { seek(s: number): void; play(): void; pause(): void } } }).__evsiuParty.player;
    p.pause();
    p.seek(40);
    p.play();
    p.pause();
  });
  await a.waitForTimeout(2500);
  expect(await video(a)).toMatchObject({ paused: true });
  // and the next Play is an ordinary one
  await showBar(a);
  await a.getByTestId('vp-playpause').click();
  await expect.poll(async () => (await video(a))?.paused, { timeout: 10_000 }).toBe(false);
});

test('a film the browser starts again by itself right after Pause: it stays paused, for everyone', async ({ browser }) => {
  const a = await home(browser, HOMES[0]);
  const b = await home(browser, HOMES[1]);
  await joinWith(b, await hostFrom(a, '/title/movie/m-meridian'));
  for (const p of [a, b]) await expect.poll(async () => ((await video(p))?.paused ? 0 : (await video(p))?.t) ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
  // Safari's engine does this now and then when the pause meets a jump (28 Dec 2026); here it is done to the film by hand
  await b.evaluate(() => {
    const v = (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video;
    v.addEventListener('pause', () => void v.play().catch(() => undefined), { once: true });
  });
  await showBar(b);
  await b.getByTestId('vp-playpause').click();
  await b.waitForTimeout(3000);
  expect([(await video(a))?.paused, (await video(b))?.paused]).toEqual([true, true]);
  await showBar(b);
  await b.getByTestId('vp-playpause').click();
  await expect.poll(async () => [(await video(a))?.paused, (await video(b))?.paused], { timeout: 10_000 }).toEqual([false, false]);
});

test('the next episode, picked by anyone: everyone goes there and stays, and a phone remote still works', async ({ browser }) => {
  test.setTimeout(240_000);
  const a = await home(browser, HOMES[0]);
  const b = await home(browser, HOMES[1]);
  const phone = await home(browser, HOMES[0]);
  await hostFrom(a, '/title/show/s-lowtide');
  const first = episode(a)!;
  const code = (await party(a)).code;
  await joinWith(b, code);
  await phone.goto(`/together/join?remote=1#${code}`);
  await phone.getByTestId('party-join-go').click();
  await expect.poll(async () => (await party(a)).members, { timeout: 20_000 }).toBe(3);
  await expect.poll(async () => (await video(b))?.t ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.3);
  // B (a guest) goes on to the next episode
  await showBar(b);
  await b.getByTestId('vp-next').click();
  await expect.poll(() => episode(b), { timeout: 15_000 }).not.toBe(first);
  const second = episode(b)!;
  await expect.poll(() => episode(a), { timeout: 20_000 }).toBe(second);
  for (let i = 0; i < 12; i++) {
    expect([episode(a), episode(b)]).toEqual([second, second]);
    await a.waitForTimeout(700);
  }
  await expect.poll(async () => Math.abs((await video(a))!.t - (await video(b))!.t), { timeout: 15_000 }).toBeLessThan(2);
  // one of them keeps the time, and both know who (29 Dec 2026: each thought the other did, and one stayed at 94 % speed)
  const keeper = (p: Page) => p.evaluate(() => (window as unknown as { __evsiuParty: { engineRef: { controller: string | null } } }).__evsiuParty.engineRef.controller);
  expect(await keeper(a)).toBe(await keeper(b));
  // the phone: it names the new episode, and its press reaches both screens without taking anyone back
  await expect(phone.locator('.party-remote-title')).toContainText(/E\d+/);
  await expect(phone.getByTestId('party-remote-play')).toHaveText('Pause', { timeout: 10_000 });
  await phone.getByTestId('party-remote-play').click();
  for (const p of [a, b]) await expect.poll(async () => (await video(p))?.paused, { timeout: 10_000 }).toBe(true);
  await a.waitForTimeout(2500);
  expect([episode(a), episode(b)]).toEqual([second, second]);
  const sn = /s(\d+)e(\d+)$/.exec(second)!;
  await expect(phone.locator('.party-remote-title')).toContainText(`S${sn[1]} E${sn[2]}`);
});

test('a TV follows the party to the next episode, and does not drop out while the new one loads', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await home(browser, HOMES[0]);
  const tv = await tvHome(browser, HOMES[1]);
  await hostFrom(a, '/title/show/s-lowtide');
  const first = episode(a)!;
  const code = (await party(a)).code;
  // the TV app closes its player without a word when the page asks it to, then comes back on screen and asks the page
  // whether it still waits for a player that is gone (MainActivity.onResume)
  await tv.addInitScript(() => {
    const w = window as unknown as { evsiuNative: { closePlayer: () => void }; __evsiuNativeGone?: (why: string) => boolean; __closed: number };
    w.__closed = 0;
    w.evsiuNative.closePlayer = () => {
      w.__closed++;
      setTimeout(() => w.__evsiuNativeGone?.('resume'), 0);
    };
  });
  await joinWith(tv, code);
  const specs = () => tv.evaluate(() => (window as unknown as { __specs: string[] }).__specs.map((s) => JSON.parse(s) as { subtitle?: string; party?: boolean }));
  await expect.poll(async () => (await specs()).length, { timeout: 20_000 }).toBe(1);
  await tvEvent(tv, { type: 'start', positionSec: 0 });
  await expect.poll(async () => (await party(a)).members, { timeout: 20_000 }).toBe(2);
  // (a play handed over a moment ago is left alone by the app's question: a party has been going for a while by the next episode)
  await tv.waitForTimeout(2000);
  await showBar(a);
  await a.getByTestId('vp-next').click();
  await expect.poll(() => episode(a), { timeout: 15_000 }).not.toBe(first);
  await expect.poll(async () => (await specs()).length, { timeout: 20_000 }).toBe(2);
  expect((await specs())[1]).toMatchObject({ party: true });
  expect(episode(tv)).toBe(episode(a));
  await tvEvent(tv, { type: 'start', positionSec: 0 });
  await tv.waitForTimeout(3000);
  expect(episode(tv)).toBe(episode(a));
  expect((await party(tv)).status).toBe('live');
  // one press, one command to the TV's player (the first episode's player is really gone)
  const pauses = async () => (await tvCommands(tv)).filter((c) => c.cmd === 'line' && /paused/.test(c.text ?? '')).length;
  const before = await pauses();
  await showBar(a);
  await a.getByTestId('vp-playpause').click();
  await expect.poll(pauses, { timeout: 10_000 }).toBe(before + 1);
  await tv.waitForTimeout(500);
  expect(await pauses()).toBe(before + 1);
});

test('two people hosting on one server at the same time: two parties that never touch each other', async ({ browser }) => {
  test.setTimeout(240_000);
  const hosts = [await home(browser, HOMES[0]), await home(browser, HOMES[0])];
  const guests = [await home(browser, HOMES[1]), await home(browser, HOMES[1])];
  // the same film, the same profile, the same minute
  const codes = [await hostFrom(hosts[0], '/title/movie/m-meridian'), await hostFrom(hosts[1], '/title/movie/m-meridian')];
  expect(codes[0]).not.toBe(codes[1]);
  await joinWith(guests[0], codes[0]);
  await joinWith(guests[1], codes[1]);
  for (const p of [...hosts, ...guests]) await expect.poll(async () => (await party(p)).members, { timeout: 20_000 }).toBe(2);
  for (const p of guests) await expect.poll(async () => (await video(p))?.paused, { timeout: 30_000 }).toBe(false);
  // a pause in the first party pauses that one only
  await showBar(guests[0]);
  await guests[0].getByTestId('vp-playpause').click();
  await expect.poll(async () => (await video(hosts[0]))?.paused, { timeout: 10_000 }).toBe(true);
  await hosts[1].waitForTimeout(1500);
  for (const p of [hosts[1], guests[1]]) expect((await video(p))?.paused).toBe(false);
  // chat stays in its own party
  await hosts[1].getByTestId('party-input').fill('second party only');
  await hosts[1].getByTestId('party-input').press('Enter');
  await expect(guests[1].getByTestId('party-chat')).toContainText('second party only', { timeout: 10_000 });
  for (const p of [hosts[0], guests[0]]) expect((await party(p)).lines.join()).not.toContain('second party only');
  // the first host ends theirs: the second goes on
  await hosts[0].getByTestId('party-panel-leave').click();
  await expect.poll(async () => (await party(guests[0])).status, { timeout: 10_000 }).toBe('off');
  await hosts[1].waitForTimeout(1500);
  for (const p of [hosts[1], guests[1]]) expect(await party(p)).toMatchObject({ status: 'live', members: 2 });
});

test('two hosts on two servers sharing one relay: each home joins the other’s party, a paused party stays paused', async ({ browser }) => {
  test.setTimeout(240_000);
  const hosts = [await home(browser, HOMES[0]), await home(browser, HOMES[1])];
  const guests = [await home(browser, HOMES[1]), await home(browser, HOMES[0])];
  const codes = [await hostFrom(hosts[0], '/title/movie/m-meridian'), await hostFrom(hosts[1], '/title/movie/m-meridian')];
  await showBar(hosts[0]);
  await hosts[0].getByTestId('vp-playpause').click();
  await expect.poll(async () => (await video(hosts[0]))?.paused, { timeout: 10_000 }).toBe(true);
  await joinWith(guests[0], codes[0]);
  await joinWith(guests[1], codes[1]);
  for (const p of [...hosts, ...guests]) await expect.poll(async () => (await party(p)).members, { timeout: 20_000 }).toBe(2);
  await expect.poll(async () => (await video(guests[1]))?.paused, { timeout: 30_000 }).toBe(false);
  // the paused party: the newcomer's film loads, and stops where the party is; it starts nobody
  await hosts[0].waitForTimeout(6000);
  for (const p of [hosts[0], guests[0]]) expect((await video(p))?.paused).toBe(true);
  expect(Math.abs((await video(hosts[0]))!.t - (await video(guests[0]))!.t)).toBeLessThan(1.5);
  expect((await video(hosts[1]))?.paused).toBe(false);
  // and one press starts both
  await showBar(guests[0]);
  await guests[0].getByTestId('vp-playpause').click();
  for (const p of [hosts[0], guests[0]]) await expect.poll(async () => (await video(p))?.paused, { timeout: 10_000 }).toBe(false);
});

test('a long pause: whoever presses play again, everyone goes on (a player paused for long opens a new stream first)', async ({ browser }) => {
  test.setTimeout(150_000);
  const a = await home(browser, HOMES[0]);
  const b = await home(browser, HOMES[1]);
  for (const p of [a, b]) await p.addInitScript(() => ((window as unknown as { __evsiuRecoveryOpts: object }).__evsiuRecoveryOpts = { longPauseHlsMs: 1500, longPauseDirectMs: 1500 }));
  await joinWith(b, await hostFrom(a, '/title/movie/m-meridian'));
  for (const p of [a, b]) await expect.poll(async () => ((await video(p))?.paused ? 0 : (await video(p))?.t) ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.5);
  for (const who of [b, a]) {
    await showBar(who);
    await who.getByTestId('vp-playpause').click();
    for (const p of [a, b]) await expect.poll(async () => (await video(p))?.paused, { timeout: 10_000 }).toBe(true);
    await who.waitForTimeout(2500);
    const at = (await video(a))!.t;
    await showBar(who);
    await who.getByTestId('vp-playpause').click();
    for (const p of [a, b]) await expect.poll(async () => ((await video(p))?.paused ? 0 : (await video(p))?.t) ?? 0, { timeout: 15_000 }).toBeGreaterThan(at + 0.5);
    await who.waitForTimeout(1500);
    for (const p of [a, b]) expect((await video(p))?.paused).toBe(false);
  }
});

test('two TVs of one profile waiting for a party: the list tells them apart by the code on their screens', async ({ browser }) => {
  test.setTimeout(120_000);
  const tvs = [await home(browser, HOMES[0]), await home(browser, HOMES[0])];
  const codes: string[] = [];
  for (const [i, t] of tvs.entries()) {
    await t.setExtraHTTPHeaders({ 'x-mock-screen': `tv${i}` }); // two TVs are two sessions on a live server
    await t.goto('/together/tv');
    await expect(t.getByTestId('party-tv-code')).toHaveText(/^[A-Z]{6}$/, { timeout: 15_000 });
    codes.push((await t.getByTestId('party-tv-code').textContent())!.trim());
  }
  const host = await home(browser, HOMES[0]);
  await hostFrom(host, '/title/movie/m-meridian');
  const code = (await party(host)).code;
  const phone = await home(browser, HOMES[0]);
  await phone.goto('/together/pair');
  await phone.getByTestId('party-pair-link').fill(code);
  const second = phone.getByTestId('party-pair-tv').filter({ hasText: codes[1] });
  await expect(second).toHaveCount(1, { timeout: 15_000 });
  await second.click();
  await expect(tvs[1]).toHaveURL(/\/play\//, { timeout: 20_000 });
  await expect(tvs[0]).toHaveURL(/\/together\/tv/);
});

test('a full party says so to the thirteenth person, and the twelve in it carry on', async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await home(browser, HOMES[0]);
  const code = await hostFrom(a, '/title/movie/m-meridian');
  await a.evaluate(() => {
    const h = (window as unknown as { __evsiuParty: { current: { invite: { r: string; i: string } } } }).__evsiuParty.current.invite;
    (window as unknown as { __fill: WebSocket[] }).__fill = Array.from({ length: 11 }, () => new WebSocket(`${h.r}/room/${h.i}`));
  });
  await expect.poll(() => a.evaluate(() => (window as unknown as { __fill: WebSocket[] }).__fill.filter((s) => s.readyState === 1).length), { timeout: 10_000 }).toBe(11);
  const b = await home(browser, HOMES[1]);
  await joinWith(b, code);
  await expect(b.getByText(/This party is full/)).toBeVisible({ timeout: 15_000 });
  expect((await party(b)).status).toBe('off');
  expect((await party(a)).status).toBe('live');
  expect((await video(a))?.paused).toBe(false);
});
