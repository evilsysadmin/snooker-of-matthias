// Real Chromium smoke against the production Vite preview, not a mocked canvas.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import { samplePngRGB, screenshotShowsFelt, readPngRgbRect } from './pngFeltProbe.mjs';
import { TOP_CAMERA_FILL, PRECISION_ZOOM } from '../src/poolVisuals.js';
import { TABLE } from '../src/physics.js';

mkdirSync('artifacts', { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  for (const config of [
    { name: 'desktop', viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
    { name: 'mobile', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  ]) {
    const context = await browser.newContext({
      viewport: config.viewport, deviceScaleFactor: 1,
      isMobile: config.isMobile, hasTouch: config.hasTouch,
    });
    const page = await context.newPage();
    // A real CI build embeds github.sha. Mock the *same* published release
    // first, so no update banner appears unless release.json genuinely moves.
    const verifiedBuildSha = process.env.VITE_SOURCE_SHA || process.env.GITHUB_SHA;
    let publishedSha = /^[a-f0-9]{40}$/.test(verifiedBuildSha || '')
      ? verifiedBuildSha : 'a'.repeat(40);
    // Exercise the protected release.json contract without a live login.
    const noteBody=()=>JSON.stringify({schema:1,source_sha:publishedSha,entries:[
      {id:'release-notice-details',kind:'new',text:'Ya instalada'},
      {id:'next-one',kind:'new',text:'Nueva modalidad'}, {id:'next-two',kind:'fix',text:'Tiro más claro'},
      {id:'next-three',kind:'improvement',text:'Consejos nuevos'}, {id:'next-four',kind:'fix',text:'Cuarta novedad'},
    ]});
    await page.route('**/release.json', (route) => {const raw=noteBody();return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        schema: 1, application: 'snooker-of-matthias',
        environment: 'staging', source_sha: publishedSha,
        authentication: { provider: 'shadowops-id', audience: 'snooker', required: true },
        files: {'release-notes.json':{sha256:createHash('sha256').update(raw).digest('hex'),bytes:Buffer.byteLength(raw)}},
      }),
    });});
    await page.route('**/release-notes.json', route => route.fulfill({status:200,contentType:'application/json',body:noteBody()}));
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });
    await page.locator('#viewport canvas').waitFor({ state: 'visible' });
    await page.waitForTimeout(900);
    const dimensions = await page.locator('#viewport canvas').evaluate(
      (canvas) => ({ w: canvas.width, h: canvas.height }),
    );
    assert.ok(dimensions.w >= 350 && dimensions.h >= 500, '3D canvas should have dimensions');
    assert.equal(await page.locator('#shots').innerText(), '00');
    assert.match(await page.locator('#potted').innerText(), /15 en mesa/, 'pool starts with 15 objects remaining');
    assert.equal(await page.locator('#viewport').getAttribute('data-camera'), 'top');
    assert.equal(await page.locator('#camera-top').getAttribute('aria-pressed'), 'true');
    const layout = await page.evaluate(() => {
      const rect = (query) => document.querySelector(query).getBoundingClientRect();
      return {
        viewport: rect('#viewport'), header: rect('.topbar'),
        brand: rect('.brand'), scoreboard: rect('.scoreboard'),
        controls: rect('.bottom-panel'), switcher: rect('.camera-switch'),
        pageWidth: document.documentElement.scrollWidth,
        windowWidth: window.innerWidth,
      };
    });
    assert.ok(layout.viewport.top >= layout.header.bottom - 1, 'table viewport clears header');
    if (!config.isMobile) {
      assert.ok(layout.viewport.height >= 680,
        'desktop gets a larger table viewport instead of empty vertical bands');
      assert.ok(layout.controls.width >= 1150, 'controls use available desktop width');
    }
    assert.ok(layout.viewport.bottom <= layout.controls.top + 1,
      'table viewport clears controls: ' + JSON.stringify({
        viewportTop: layout.viewport.top, viewportBottom: layout.viewport.bottom,
        controlTop: layout.controls.top, controlBottom: layout.controls.bottom,
        screen: config.viewport,
      }));
    const overlaps = (a, b) =>
      a.left < b.right - 1 && a.right > b.left + 1 &&
      a.top < b.bottom - 1 && a.bottom > b.top + 1;
    assert.ok(!overlaps(layout.switcher, layout.brand), 'camera switch clears brand');
    assert.ok(!overlaps(layout.switcher, layout.scoreboard), 'camera switch clears scoreboard');
    assert.ok(layout.switcher.bottom < layout.controls.top, 'camera switch clears controls');
    if (config.isMobile) {
      assert.equal(await page.locator('#precision-zoom').isVisible(), false,
        'portrait phone keeps its uncluttered controls');
      assert.equal(await page.locator('#precision-zoom-compact').isVisible(), false,
        'portrait phone must not lose space to a desktop zoom shortcut');
      assert.equal(await page.locator('#precision-recenter').isVisible(), false,
        'phone must not lose playfield room to desktop camera recovery');
      assert.ok(layout.switcher.bottom <= layout.viewport.top + 35,
        'mobile camera selector stays above the upper tabletop cushion');
    }
    assert.ok(layout.pageWidth <= layout.windowWidth + 1, 'no horizontal scrolling');
    const portrait = layout.viewport.width <= 700 &&
      layout.viewport.height > layout.viewport.width * 1.15;
    const aspect = layout.viewport.width / layout.viewport.height;
    const hh = Math.max((portrait ? 4.75 : 2.51) / TOP_CAMERA_FILL,
      (portrait ? 2.51 : 4.75) / (aspect * TOP_CAMERA_FILL));
    const apparentTableWidth = (portrait ? 5.02 : 9.5) *
      layout.viewport.height / (2 * hh);
    const usableFraction = apparentTableWidth / layout.viewport.width;
    assert.ok(usableFraction >= (config.isMobile ? 0.67 : 0.88),
      config.name + ' table should fill the playfield, including larger balls; visible fraction=' +
      usableFraction.toFixed(3));
    const soundControl = page.locator('#sound-toggle');
    assert.equal(await soundControl.getAttribute('aria-pressed'), 'true',
      'sound effects are enabled but must not autoplay');
    await soundControl.click();
    assert.equal(await soundControl.getAttribute('aria-pressed'), 'false');
    assert.equal(await soundControl.getAttribute('aria-label'), 'Activar efectos de sonido');
    assert.equal(await page.evaluate(() => localStorage.getItem('shadowops.billiards.effects.v1')),
      'off', 'muting saves a bounded browser-only preference');
    await soundControl.click();
    assert.equal(await soundControl.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('shadowops.billiards.effects.v1')),
      'on', 'sound may be re-enabled after a real gesture');
    const spinControl = page.locator('#spin-cycle');
    assert.equal(await spinControl.getAttribute('data-spin'), '0', 'default shot uses centre hit');
    assert.equal(await spinControl.locator('.spin-disc .spin-dot').count(), 1,
      'spin power is represented by a physical cue-ball with marked contact');
    const selectSpin = async () => {
      if (config.isMobile) await spinControl.tap();
      else await spinControl.click();
    };
    await selectSpin();
    assert.equal(await spinControl.getAttribute('data-spin'), '1', 'follow selectable');
    await selectSpin();
    assert.equal(await spinControl.getAttribute('data-spin'), '-1', 'draw selectable');
    await selectSpin();
    assert.equal(await spinControl.getAttribute('data-spin'), '0', 'centre selectable again');
    await selectSpin();
    assert.equal(await spinControl.getAttribute('data-spin'), '1');
    assert.equal(await page.locator('#shots').innerText(), '00', 'spin choice never fires a shot');
    if (!config.isMobile) {
      assert.equal(await page.locator('#precision-zoom').isVisible(), false,
        'standard desktop keeps camera controls off its six-pocket tabletop');
      const compactZoom = page.locator('#precision-zoom-compact');
      assert.equal(await compactZoom.isVisible(), true,
        '1440 desktop must expose precision zoom in the lower control rail');
      assert.equal(await compactZoom.getAttribute('aria-pressed'), 'false');
      const compactBounds = await compactZoom.boundingBox();
      assert.ok(compactBounds.y >= layout.controls.top - 1 &&
          compactBounds.y + compactBounds.height <= layout.controls.bottom + 1,
        'compact zoom control must never cover the tabletop');
      await compactZoom.click();
      assert.equal(await page.locator('#viewport').getAttribute('data-zoom'), 'precision');
      assert.equal(await compactZoom.getAttribute('aria-pressed'), 'true');
      assert.match(await compactZoom.innerText(), /1,4/);
      const recenter = page.locator('#precision-recenter');
      assert.equal(await recenter.isVisible(), false,
        'recenter recovery stays invisible until camera is manually offset');
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('Shift+ArrowRight');
      assert.equal(await recenter.isVisible(), true,
        'desktop manual precision pan reveals return-to-white button');
      const shiftedFocus = Number(await page.locator('#viewport').getAttribute('data-camera-focus-x'));
      assert.ok(shiftedFocus > -0.175 + 0.22);
      await recenter.click();
      assert.equal(await recenter.isVisible(), false,
        'click recovery returns to the cue and hides the contextual control');
      assert.ok(Math.abs(Number(await page.locator('#viewport').getAttribute('data-camera-focus-x')) +
        0.175) < 0.005, 'return-to-white restores the true cue-rack midpoint');
      assert.equal(await page.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('Shift+ArrowRight');
      assert.equal(await recenter.isVisible(), true);
      await page.keyboard.press('KeyC');
      assert.equal(await recenter.isVisible(), false,
        'C shortcut restores white focus with no other controls focused');
      assert.equal(await page.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
      assert.equal(await page.locator('#shots').innerText(), '00');
      await page.keyboard.press('KeyZ');
      assert.equal(await page.locator('#viewport').getAttribute('data-zoom'), 'full');
      await page.keyboard.press('KeyZ');
      assert.equal(await page.locator('#viewport').getAttribute('data-zoom'), 'precision');
      await page.keyboard.press('KeyZ');
      assert.equal(await page.locator('#viewport').getAttribute('data-zoom'), 'full');
      assert.equal(await compactZoom.getAttribute('aria-pressed'), 'false');
      assert.equal(await page.locator('#shots').innerText(), '00',
        'camera shortcut and compact button must never strike');
      assert.equal(await page.locator('.fine-aim').isVisible(), true,
        'canonical wide desktop HUD shows precise aiming controls');
      // Unfocused arrow keys use the same deterministic 0.5-degree nudges.
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('ArrowLeft');
      assert.equal(await page.locator('#fine-angle').innerText(), '−0,5°');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.locator('#fine-angle').innerText(), '0,0°');
      assert.equal(await page.locator('#shots').innerText(), '00');
    }
    // Point at the apex of the pool triangle from the centred cue position. Project known
    // world coordinates through the same orthographic framing in both sizes.
    const rackScreen = await page.locator('#viewport canvas').evaluate((canvas, fill) => {
      const rect = canvas.getBoundingClientRect();
      const aspect = rect.width / rect.height;
      const portrait = rect.width <= 700 && rect.height > rect.width * 1.15;
      const halfWorldWidth = portrait ? 2.51 : 4.75;
      const halfWorldHeight = portrait ? 4.75 : 2.51;
      const halfHeight = Math.max(halfWorldHeight / fill, halfWorldWidth / (aspect * fill));
      const scale = rect.height / (2 * halfHeight);
      const rackX = 2.05, rackZ = 0;
      return portrait
        ? { x: rect.left + rect.width / 2 + rackZ * scale,
            y: rect.top + rect.height / 2 - rackX * scale }
        : { x: rect.left + rect.width / 2 + rackX * scale,
            y: rect.top + rect.height / 2 + rackZ * scale };
    }, TOP_CAMERA_FILL);
    await page.mouse.move(rackScreen.x, rackScreen.y);
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
    const lens = page.locator('#target-lens');
    if (config.isMobile) {
      await lens.waitFor({ state: 'visible' });
      assert.equal(await lens.getAttribute('data-ball-id'), '1',
        'the magnifier must identify the real predicted first contact');
      assert.match(await lens.innerText(), /01/);
      assert.equal(await lens.getAttribute('data-striped'), 'false');
      const targetBounds = await lens.boundingBox();
      const viewportBounds = await page.locator('#viewport').boundingBox();
      assert.ok(targetBounds.x >= viewportBounds.x && targetBounds.x + targetBounds.width <= viewportBounds.x + viewportBounds.width,
        'mobile lens stays inside the viewport gutter');
      assert.equal(await lens.evaluate((el) => getComputedStyle(el).pointerEvents), 'none',
        'lens may never block touch aiming');
    } else {
      assert.equal(await lens.isVisible(), false, 'desktop keeps its uncluttered table');
    }
    // The spin-selection smoke above deliberately left follow enabled.
    // Switch to NEUTRAL before checking neutral-only stopping-distance logic;
    // restore follow afterwards so later spin/game contracts are unchanged.
    assert.equal(await spinControl.getAttribute('data-spin'), '1');
    await selectSpin(); // Follow -> Draw
    await selectSpin(); // Draw -> Centre
    assert.equal(await spinControl.getAttribute('data-spin'), '0');
    // A 5% neutral stroke cannot reach the distant rack. Its guide should
    // stop nearby, without a false first-hit target or a misleading mobile lens.
    await page.locator('#power').evaluate((input) => {
      input.value = '5';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => Number(document.querySelector('#viewport')?.dataset.aimStop) > 0);
    const stopDistance = Number(await page.locator('#viewport').getAttribute('data-aim-stop'));
    assert.ok(stopDistance > 0.045 && stopDistance < 0.2,
      'soft-shot marker must be near the cue, not at the distant rack');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-target'), '',
      'do not claim a first-ball hit when the cue stops short');
    assert.equal(await lens.isVisible(), false,
      'mobile magnifier must hide when power cannot reach the target');
    await page.locator('#power').evaluate((input) => {
      input.value = '55';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-stop'), '',
      'restoring normal power must clear the short-stop hint');
    if (config.isMobile) await lens.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#shots').innerText(), '00',
      'power-only preview must not fire a shot');
    await selectSpin(); // Centre -> Follow, preserve prior input state
    assert.equal(await spinControl.getAttribute('data-spin'), '1');
    // A soft follow/draw stroke cannot reach the opening rack either. Unlike
    // centre spin, its truncated guide is a bound, NEVER an exact stop dot.
    for (const expectedSpin of ['1', '-1']) {
      assert.equal(await spinControl.getAttribute('data-spin'), expectedSpin);
      await page.locator('#power').evaluate((input) => {
        input.value = '5';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.waitForFunction(() =>
        Number(document.querySelector('#viewport')?.dataset.aimSpinLimit) > 0);
      const cap = Number(await page.locator('#viewport').getAttribute('data-aim-spin-limit'));
      assert.ok(cap < 0.3, '5% spin has too little total impulse to reach distant rack');
      assert.equal(await page.locator('#viewport').getAttribute('data-aim-target'), '');
      assert.equal(await page.locator('#viewport').getAttribute('data-aim-stop'), '',
        'spin limit is not a promised rest position');
      assert.equal(await lens.isVisible(), false);
      await page.locator('#power').evaluate((input) => {
        input.value = '55';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
      assert.equal(await page.locator('#viewport').getAttribute('data-aim-spin-limit'), '');
      if (config.isMobile) await lens.waitFor({ state: 'visible' });
      if (expectedSpin === '1') await selectSpin(); // Follow -> Draw
    }
    await selectSpin(); // Draw -> Centre
    await selectSpin(); // Centre -> Follow, restore prior test state
    assert.equal(await spinControl.getAttribute('data-spin'), '1');
    assert.equal(await page.locator('#shots').innerText(), '00',
      'spin preview bounds never fire a shot');
    // The actual opening rack offers a clear line towards the upper-left
    // corner's long-rail jaw. The guide must now identify that physical jaw.
    const jawScreen = await page.locator('#viewport canvas').evaluate((canvas, fill) => {
      const rect = canvas.getBoundingClientRect();
      const aspect = rect.width / rect.height;
      const portrait = rect.width <= 700 && rect.height > rect.width * 1.15;
      const halfWorldWidth = portrait ? 2.51 : 4.75;
      const halfWorldHeight = portrait ? 4.75 : 2.51;
      const halfHeight = Math.max(halfWorldHeight / fill, halfWorldWidth / (aspect * fill));
      const scale = rect.height / (2 * halfHeight);
      const x = -4.12, z = 2.105;
      return portrait
        ? { x: rect.left + rect.width / 2 + z * scale,
            y: rect.top + rect.height / 2 - x * scale }
        : { x: rect.left + rect.width / 2 + x * scale,
            y: rect.top + rect.height / 2 + z * scale };
    }, TOP_CAMERA_FILL);
    await page.mouse.move(jawScreen.x, jawScreen.y);
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimJaw !== '');
    assert.equal(await lens.isVisible(), false,
      'the first-contact magnifier never invents a ball when aiming at a jaw');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-target'), '',
      'a jaw hit must not be incorrectly marked as a ball hit');
    await page.screenshot({
      path: 'artifacts/snooker-' + config.name + '-jaw-guide.png', fullPage: true,
      animations: 'disabled',
    });
    // Point to an unobstructed long rail: neither a pocket nor a jaw.
    const railScreen = await page.locator('#viewport canvas').evaluate((canvas, fill) => {
      const rect = canvas.getBoundingClientRect();
      const aspect = rect.width / rect.height;
      const portrait = rect.width <= 700 && rect.height > rect.width * 1.15;
      const hw = portrait ? 2.51 : 4.75, hh = portrait ? 4.75 : 2.51;
      const halfHeight = Math.max(hh / fill, hw / (aspect * fill));
      const scale = rect.height / (2 * halfHeight);
      const x = -2.4, z = 1.35;
      return portrait
        ? { x: rect.left + rect.width / 2 + z * scale,
            y: rect.top + rect.height / 2 - x * scale }
        : { x: rect.left + rect.width / 2 + x * scale,
            y: rect.top + rect.height / 2 + z * scale };
    }, TOP_CAMERA_FILL);
    await page.mouse.move(railScreen.x, railScreen.y);
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimRail === 'z');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-pocket'), '',
      'bank entry must never be advertised as a clean pocket');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-jaw'), '',
      'a straight rail must not be advertised as a rounded jaw');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-bank'), '',
      'full-table mode stays uncluttered: one-bank line is precision-only');
    assert.equal(await lens.isVisible(), false,
      'a rail must not invent a first-hit object-ball magnifier');
    await page.mouse.move(rackScreen.x, rackScreen.y);
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
    if (config.isMobile) {
      // Real Chromium multi-touch (CDP, not synthetic DOM events): the first
      // finger controls the cue even when a second finger taps/drags/leaves.
      const cdp = await context.newCDPSession(page);
      const first = { id: 51, x: rackScreen.x, y: rackScreen.y };
      const second = { id: 52, x: railScreen.x, y: railScreen.y };
      try {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [first],
        });
        await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [first, second],
        });
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [first,
            { ...second, x: second.x + 8, y: second.y - 5 }],
        });
        assert.equal(await page.locator('#viewport').getAttribute('data-aim-target'), '1',
          'second finger cannot hijack the first-finger aiming direction');
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchEnd', touchPoints: [first],
        });
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ ...first, x: railScreen.x, y: railScreen.y }],
        });
        await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimRail === 'z',
          undefined, { timeout: 5000 });
        assert.equal(await page.locator('#viewport').getAttribute('data-aim-target'), '',
          'primary drag continues when second finger is released');
      } finally {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchEnd', touchPoints: [],
        });
        await cdp.detach();
      }
      await page.mouse.move(rackScreen.x, rackScreen.y);
      await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
      assert.equal(await page.locator('#shots').innerText(), '00',
        'multi-touch aiming never fires a shot');
    }
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-rail'), '',
      'direct re-aiming clears the previous band marker');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-jaw'), '',
      'direct re-aiming clears the previous jaw highlight');
    if (config.isMobile) {
      assert.equal(await page.locator('#fine-angle').innerText(), '0,0°');
      await page.locator('#fine-right').tap();
      assert.equal(await page.locator('#fine-angle').innerText(), '+0,5°');
      assert.equal(await page.locator('#shots').innerText(), '00', 'fine aim does not fire');
      await page.locator('#fine-left').tap();
      assert.equal(await page.locator('#fine-angle').innerText(), '0,0°');
      await page.locator('#fine-left').tap();
      assert.equal(await page.locator('#fine-angle').innerText(), '−0,5°');
      // A fresh pointer aim is the new baseline. Controls never change the score.
      await page.mouse.move(rackScreen.x + 1, rackScreen.y);
      await page.waitForFunction(() => document.querySelector('#fine-angle')?.textContent === '0,0°');
      await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
      await page.locator('#fine-right').tap();
      assert.equal(await page.locator('#fine-angle').innerText(), '+0,5°');
    }
    const topPng = await page.screenshot({
      path: 'artifacts/snooker-' + config.name + '-top.png', fullPage: true,
      animations: 'disabled',
    });
    const tableRect = await page.locator('#viewport').boundingBox();
    assert.ok(screenshotShowsFelt(topPng, tableRect),
      config.name + ' top camera must paint real green felt, not an empty WebGL canvas');
    // The cue is much smaller in portrait. Verify its dark marker in actual
    // WebGL screenshot pixels on BOTH desktop and a 390px touch viewport.
    // DOM/CSS-only embellishments cannot satisfy this visual contract.
    const cueCenter = await page.locator('#viewport canvas').evaluate((canvas, fill) => {
      const rect = canvas.getBoundingClientRect();
      const aspect = rect.width / rect.height;
      const portrait = rect.width <= 700 && rect.height > rect.width * 1.15;
      const hw = portrait ? 2.51 : 4.75;
      const hh = portrait ? 4.75 : 2.51;
      const halfHeight = Math.max(hh / fill, hw / (aspect * fill));
      const scale = rect.height / (2 * halfHeight);
      return portrait
        ? { x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2 + 2.4 * scale }
        : { x: rect.left + rect.width / 2 - 2.4 * scale,
            y: rect.top + rect.height / 2 };
    }, TOP_CAMERA_FILL);
    const cuePixel = samplePngRGB(topPng, Math.round(cueCenter.x), Math.round(cueCenter.y));
    assert.ok(cuePixel[0] < 155 && cuePixel[2] > cuePixel[0] * 1.18,
      config.name + ' cue spot must contrast against ivory even at phone scale: ' + cuePixel);
    assert.equal(await page.locator('#viewport').getAttribute('data-cue-locator'), 'ready',
      'only the actual playable cue should have its selection marker visible');

    await page.locator('#camera-3d').click();
    assert.equal(await page.locator('#viewport').getAttribute('data-camera'), '3d');
    assert.equal(await page.locator('#camera-3d').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#viewport').getAttribute('data-aim-target'), '1',
      'camera switch preserves predicted first contact');
    await page.screenshot({
      path: 'artifacts/snooker-' + config.name + '-3d.png', fullPage: true,
      animations: 'disabled',
    });
    await page.locator('#camera-top').click();
    assert.equal(await page.locator('#viewport').getAttribute('data-camera'), 'top');
    // A focused camera button should accept Space without firing a shot.
    await page.locator('#camera-3d').focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('#viewport').getAttribute('data-camera'), '3d');
    assert.equal(await page.locator('#shots').innerText(), '00');
    await page.locator('#camera-top').click();
    if (config.isMobile) await page.locator('#strike').tap();
    else await page.locator('#strike').click();
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '01');
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueLocator === '',
      undefined, { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '',
      undefined, { timeout: 5000 });
    assert.equal(await lens.isVisible(), false, 'contact lens hides during a real shot');
    assert.equal(await spinControl.isDisabled(), true, 'cannot change spin while the balls roll');
    if (config.isMobile) assert.equal(await page.locator('#fine-right').isDisabled(), true,
      'fine aim is disabled while balls move');
    await page.locator('#camera-3d').click();
    assert.equal(await page.locator('#shots').innerText(), '01', 'camera switch preserves live game');
    await page.locator('#camera-top').click();
    await page.locator('#restart').click();
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '00');
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueLocator === 'ready');
    assert.equal(await spinControl.getAttribute('data-spin'), '0', 'restart resets spin');
    // The stroke button accepts a deliberate hold on both desktop and mobile.
    const strikeBounds = await page.locator('#strike').boundingBox();
    const sx = strikeBounds.x + strikeBounds.width / 2;
    const sy = strikeBounds.y + strikeBounds.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.waitForFunction(() => document.querySelector('#strike')?.classList.contains('charging') &&
      Number(document.querySelector('#power')?.value) >= 35);
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueCharge === 'active');
    assert.equal(await page.locator('#shots').innerText(), '00', 'holding only charges, no premature shot');
    await page.screenshot({
      path: 'artifacts/snooker-' + config.name + '-charging.png', fullPage: true,
      animations: 'disabled',
    });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '01');
    assert.equal(await page.locator('#strike').evaluate((el) => el.classList.contains('charging')),
      false, 'charging state clears upon release');
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueCharge === '');
    assert.equal(await page.locator('#shots').innerText(), '01', 'visual stroke must not duplicate physics shots');
    await page.locator('#restart').click();
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '00');
    // Dragging off the button cancels the charge rather than firing unexpectedly.
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.waitForFunction(() => Number(document.querySelector('#power')?.value) >= 25);
    await page.mouse.move(sx, sy - 130);
    await page.mouse.up();
    assert.equal(await page.locator('#shots').innerText(), '00', 'release outside cancels');
    assert.equal(await page.locator('#strike').evaluate((el) => el.classList.contains('charging')),
      false, 'cancel clears charging state');
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueCharge === '');
    assert.equal(await page.locator('#shots').innerText(), '00',
      'cancelled pull-back never sends a hidden impulse');
    if (config.isMobile) assert.equal(await page.locator('#fine-angle').innerText(), '0,0°',
      'restart resets the fine-aim adjustment');
    // A quick Space tap must match a quick mouse/touch tap: selected slider
    // power, not the tiny charge accumulated in a single keyboard event.
    await page.locator('#power').evaluate((input) => {
      input.value = '68';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '01');
    assert.equal(await page.locator('#power-value').innerText(), '68%',
      'quick keyboard Space uses selected slider power');
    await page.locator('#restart').click();
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '00');
    await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueLocator === 'ready');
    // Escape cancels a charged keyboard stroke without firing; the original
    // preset is restored even after the live charge meter has changed.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.down('Space');
    await page.waitForFunction(() => document.querySelector('#strike')?.classList.contains('charging') &&
      Number(document.querySelector('#power')?.value) >= 25);
    await page.keyboard.press('Escape');
    await page.keyboard.up('Space');
    assert.equal(await page.locator('#shots').innerText(), '00',
      'Escape must not shoot an armed keyboard stroke');
    assert.equal(await page.locator('#power-value').innerText(), '68%',
      'Escape restores the selected power');
    assert.equal(await page.locator('#strike').evaluate((el) => el.classList.contains('charging')),
      false, 'cancelled keyboard hold leaves no charged button');
    // Blur the reset button so Space exercises gameplay charge, not native button activation.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.down('Space');
    await page.waitForFunction(() => Number(document.querySelector('#power')?.value) >= 35);
    await page.keyboard.up('Space');
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '01');
    await page.locator('#restart').click();
    await page.waitForFunction(() => document.querySelector('#shots')?.textContent === '00');
    // The break actually changes shot state; restart restores the entire
    // fifteen-ball pool rack with no red/colour respotting phase.
    await page.locator('#restart').click();
    await page.waitForFunction(() =>
      document.querySelector('#shots')?.textContent === '00' &&
      (document.querySelector('#potted')?.textContent || '').includes('15 en mesa'));
    assert.match(await page.locator('#potted').innerText(), /00.*15 en mesa/s);
    assert.match(await page.locator('.brand').innerText(), /BILLIARDS OF MATTHIAS/);
    assert.match(await page.locator('.table-label').innerText(), /POOL 8-BALL/);
    assert.equal(await page.locator('#update-banner').isHidden(), true,
      'no spurious banner for the current build');
    // A changed deployed SHA must not disturb a held SPACE charge. This is
    // exercised in real Chromium, not just the pure update eligibility test.
    if (!config.isMobile) {
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.down('Space');
      await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueCharge === 'active');
    }
    publishedSha = 'b'.repeat(40);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    if (!config.isMobile) {
      await page.waitForTimeout(180);
      assert.equal(await page.locator('#update-banner').isHidden(), true,
        'a held keyboard charge must not be covered by the version banner');
      assert.equal(await page.locator('#shots').innerText(), '00',
        'new release must not fire or discard a held stroke');
      // A window blur cancels the charge; a synthetic blur keeps this CI
      // test deterministic and must not cause a shot.
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.keyboard.up('Space');
    }
    await page.locator('#update-banner').waitFor({ state: 'visible' });
    if (!config.isMobile) {
      // An already-visible reminder must also yield to a *new* stroke.
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.down('Space');
      await page.waitForFunction(() => document.querySelector('#viewport')?.dataset.cueCharge === 'active');
      assert.equal(await page.locator('#update-banner').isHidden(), true,
        'active cue input takes priority over an already-visible update');
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await page.keyboard.up('Space');
      await page.locator('#update-banner').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#shots').innerText(), '00');
    }
    assert.match(await page.locator('#update-banner').innerText(), /Nueva versión disponible/);
    assert.match(await page.locator('#update-banner').innerText(), /reinicia la mesa actual/);
    assert.equal(await page.locator('#shots').innerText(), '00',
      'new-release banner does not discard the game');
    const updateRects = await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
      return {
        update: rect('#update-banner'), camera: rect('.camera-switch'),
        modes: rect('.mode-switch'), controls: rect('.bottom-panel'),
      };
    });
    assert.ok(!overlaps(updateRects.update, updateRects.camera),
      'new release notification never hides camera controls');
    assert.ok(!overlaps(updateRects.update, updateRects.modes),
      'new release notification never hides solo mode buttons');
    assert.ok(!overlaps(updateRects.update, updateRects.controls),
      'new release notification never hides the shot/restart controls');
    const notes=page.locator('#update-notes');
    await notes.waitFor({state:'visible'});
    await notes.locator('summary').first().click();
    assert.ok(await notes.getByText('Nueva modalidad',{exact:true}).isVisible());
    assert.equal(await notes.getByText('Ya instalada',{exact:true}).count(),0);
    assert.equal(await notes.getByText('Cuarta novedad',{exact:true}).isVisible(),false);
    await notes.getByText('Más novedades',{exact:true}).click();
    assert.ok(await notes.getByText('Cuarta novedad',{exact:true}).isVisible());
    assert.ok(await page.locator('#update-now').isVisible());
    const expandedRects = await page.evaluate(() => {const rect=s=>document.querySelector(s).getBoundingClientRect().toJSON();return {update:rect('#update-banner'),camera:rect('.camera-switch'),modes:rect('.mode-switch'),controls:rect('.bottom-panel')};});
    for (const control of ['camera','modes','controls']) assert.ok(!overlaps(expandedRects.update,expandedRects[control]),'expanded notes must keep controls accessible');
    assert.equal(await page.locator('#shots').innerText(),'00');
    await page.screenshot({path:`artifacts/${config.name}-player-notes.png`});
    await notes.locator('summary').first().click();
    await page.locator('#update-later').click();
    assert.equal(await page.locator('#update-banner').isHidden(), true);
    // Only solo modes are visible: the 2-player referee is retained in code
    // but deliberately deferred from the product.
    assert.equal(await page.locator('#mode-versus').count(), 0);
    const soloStatus = page.locator('#solo-status');
    assert.equal(await soloStatus.isHidden(), true);
    await page.locator('#mode-solo').click();
    assert.equal(await page.locator('#mode-solo').getAttribute('aria-pressed'), 'true');
    assert.equal(await soloStatus.isVisible(), true);
    assert.match(await soloStatus.innerText(), /Desafío 15.*15 restantes.*Sin récord/);
    if (config.isMobile) {
      const positions = await page.evaluate(() => ({
        status: document.querySelector('#solo-status').getBoundingClientRect().toJSON(),
        canvas: document.querySelector('#viewport').getBoundingClientRect().toJSON(),
      }));
      assert.ok(positions.status.bottom <= positions.canvas.top + 48,
        'challenge badge stays above the first portrait tabletop rail');
    }
    assert.equal(await page.locator('#viewport').getAttribute('data-game-mode'), 'solo');
    assert.equal(await page.locator('#shots').innerText(), '00', 'switching modes reracks cleanly');

    // A real 5% feather touch should still count as one shot and a miss.
    // The initial impulse is now scaled smoothly rather than jumping to
    // 2.7 m/s at the lowest nonzero setting.
    await page.locator('#power').evaluate((input) => {
      input.value = '5';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.locator('#strike').click();
    await page.waitForFunction(() =>
      document.querySelector('#solo-status')?.dataset.shots === '1',
      undefined, { timeout: 25000 });
    assert.equal(await soloStatus.getAttribute('data-outcome'), 'miss');
    assert.equal(await soloStatus.getAttribute('data-remaining'), '15');
    assert.equal(await soloStatus.getAttribute('data-streak'), '0');
    assert.equal(await soloStatus.getAttribute('data-scratches'), '0');
    assert.equal(await page.locator('#shots').innerText(), '01');
    assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), '');

    // Mode and camera buttons must be separate usable targets on mobile.
    if (config.isMobile) {
      const pair = await page.evaluate(() => ({
        camera: document.querySelector('.camera-switch').getBoundingClientRect().toJSON(),
        modes: document.querySelector('.mode-switch').getBoundingClientRect().toJSON(),
        sound: document.querySelector('#sound-toggle').getBoundingClientRect().toJSON(),
      }));
      assert.ok(!overlaps(pair.camera, pair.modes),
        'mobile solo and sound controls do not cover camera controls');
      assert.ok(pair.sound.width >= 33 && pair.sound.height >= 33,
        'mute control is reachable on mobile');
    }
    const soloPng = await page.screenshot({
      path: 'artifacts/billiards-' + config.name + '-solo.png',
      fullPage: true, animations: 'disabled',
    });
    // A previous mobile smoke passed despite an entirely black WebGL table
    // after the solo stroke. Check actual screenshot pixels, not just DOM/game.
    const glState = await page.locator('#viewport canvas').evaluate((canvas) => {
      const gl = canvas.getContext('webgl2');
      return { lost: gl?.isContextLost() ?? null, width: canvas.width, height: canvas.height };
    });
    assert.ok(screenshotShowsFelt(soloPng, await page.locator('#viewport').boundingBox()),
      config.name + ' solo stroke must retain visible green felt: ' + JSON.stringify(glState));

    // The record survives an explicit new rack. Storage is not used as a
    // game-state oracle; the pure referee tests cover genuinely earned bests.
    await page.evaluate(() => localStorage.setItem(
      'shadowops.billiards.solo15.best.v1',
      JSON.stringify({ version: 1, shots: 9, scratches: 1 }),
    ));
    await page.locator('#restart').click();
    await page.waitForFunction(() =>
      document.querySelector('#solo-status')?.dataset.shots === '0' &&
      document.querySelector('#shots')?.textContent === '00');
    assert.match(await soloStatus.innerText(), /Récord: 9 tiros.*1 faltas/);
    assert.equal(await page.locator('#shots').innerText(), '00');
    await page.locator('#mode-practice').click();
    await page.waitForFunction(() =>
      document.querySelector('#viewport')?.dataset.gameMode === 'practice');
    assert.equal(await soloStatus.isHidden(), true);
    assert.equal(await page.locator('#shots').innerText(), '00');

    // Real physical scratch from the opening white towards the empty
    // upper-left corner. Verify a blocked pocket jaw and drag-to-place on
    // mouse and actual mobile touch events. No physics state injections.
    const tablePoint = async (x, z) => page.locator('#viewport canvas').evaluate(
      (canvas, data) => {
        const rect = canvas.getBoundingClientRect();
        const aspect = rect.width / rect.height;
        const portrait = rect.width <= 700 && rect.height > rect.width * 1.15;
        const hw = portrait ? 2.51 : 4.75, hh = portrait ? 4.75 : 2.51;
        const halfHeight = Math.max(hh / data.fill, hw / (aspect * data.fill));
        const scale = rect.height / (2 * halfHeight);
        return portrait
          ? { x: rect.left + rect.width / 2 + data.z * scale,
              y: rect.top + rect.height / 2 - data.x * scale }
          : { x: rect.left + rect.width / 2 + data.x * scale,
              y: rect.top + rect.height / 2 + data.z * scale };
      }, { x, z, fill: TOP_CAMERA_FILL });
    // Same ray from the opening white (-2.4, 0) towards (-4.10, 1.87),
    // sampled halfway across accessible felt rather than next to the
    // mobile bottom rail overlay.
    const corner = await tablePoint(-3.25, 0.935);
    await page.locator('#power').evaluate((input) => {
      input.value = '95';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Real touch rather than emulated mouse hover on a mobile viewport:
    // this also verifies that tapping the aiming cloth is sufficient to
    // establish the outgoing cue direction.
    if (config.isMobile) await page.touchscreen.tap(corner.x, corner.y);
    else await page.mouse.move(corner.x, corner.y);
    await page.waitForFunction(() =>
      document.querySelector('#viewport')?.dataset.aimTarget !== '1',
      undefined, { timeout: 8000 });
    const cornerAimState = await page.locator('#viewport').evaluate(el => ({
      pocket: el.dataset.aimPocket, jaw: el.dataset.aimJaw,
      rail: el.dataset.aimRail, target: el.dataset.aimTarget,
      camera: el.dataset.camera, power: document.querySelector('#power')?.value,
    }));
    console.log('SCRATCH_AIM_' + config.name.toUpperCase(), cornerAimState);
    if (config.isMobile) await page.locator('#strike').tap();
    else await page.locator('#strike').click();
    try {
      await page.waitForFunction(() =>
        document.querySelector('#viewport')?.dataset.cuePlacement === 'required',
        undefined, { timeout: config.isMobile ? 45000 : 25000 });
    } catch (error) {
      console.log('SCRATCH_DIAGNOSTIC_' + config.name.toUpperCase(),
        await page.locator('#viewport').evaluate(el => ({
          placement: el.dataset.cuePlacement, aimPocket: el.dataset.aimPocket,
          aimJaw: el.dataset.aimJaw, aimRail: el.dataset.aimRail,
          strokes: document.querySelector('#shots')?.textContent,
          charge: el.dataset.cueCharge, stroke: el.dataset.stroke,
          message: document.querySelector('#commentary')?.textContent,
        })));
      throw error;
    }
    assert.equal(await page.locator('#shots').innerText(), '01',
      'a real scratch must be one shot, not a fake setup');
    // COLOCAR must obey the same release-to-commit discipline as dragging
    // over the cloth: holding or releasing outside cancels. In the old code,
    // merely pressing the button respawned the white immediately.
    assert.match(await page.locator('#strike').innerText(), /COLOCAR/);
    const placeRect = await page.locator('#strike').boundingBox();
    const placeInside = {
      x: placeRect.x + placeRect.width / 2,
      y: placeRect.y + placeRect.height / 2,
    };
    const placeOutside = { x: placeInside.x, y: placeRect.y - 100 };
    if (config.isMobile) {
      const btnCdp = await context.newCDPSession(page);
      try {
        await btnCdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [{ id: 70, ...placeInside }],
        });
        assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required',
          'mobile COLOCAR touch-down must not commit ball-in-hand');
        await btnCdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ id: 70, ...placeOutside }],
        });
        await btnCdp.send('Input.dispatchTouchEvent', {
          type: 'touchEnd', touchPoints: [],
        });
      } finally {
        await btnCdp.detach();
      }
    } else {
      await page.mouse.move(placeInside.x, placeInside.y);
      await page.mouse.down();
      assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required',
        'desktop COLOCAR mouse-down must not commit ball-in-hand');
      await page.mouse.move(placeOutside.x, placeOutside.y);
      await page.mouse.up();
    }
    assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required',
      'releasing COLOCAR outside must cancel without moving the white');
    assert.equal(await page.locator('#shots').innerText(), '01');
    const jaw = await tablePoint(0.25, 1.975);
    const start = await tablePoint(-3, 0.4);
    const end = await tablePoint(-3.05, -0.35);
    if (config.isMobile) {
      const cdp = await context.newCDPSession(page);
      const touch = (id, p) => ({ id, x: p.x, y: p.y });
      try {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [touch(64, jaw)],
        });
        await page.waitForFunction(() =>
          document.querySelector('#viewport')?.dataset.placementCandidate === 'blocked');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required',
          'a pocket jaw cannot accept a white ball');
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [touch(65, start)],
        });
        await page.waitForFunction(() =>
          document.querySelector('#viewport')?.dataset.placementCandidate === 'valid');
        assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required',
          'pressing the felt only previews; finger release must commit placement');
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [touch(65, end)],
        });
        assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required',
          'dragging the white does not commit prematurely');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } finally {
        // The successful path already released both touches. Sending an
        // extra TouchEnd without any active contact is a CDP protocol error.
        await cdp.detach();
      }
    } else {
      await page.mouse.move(jaw.x, jaw.y);
      await page.mouse.down();
      await page.waitForFunction(() =>
        document.querySelector('#viewport')?.dataset.placementCandidate === 'blocked');
      await page.mouse.up();
      assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required');
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.waitForFunction(() =>
        document.querySelector('#viewport')?.dataset.placementCandidate === 'valid');
      assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required');
      await page.mouse.move(end.x, end.y, { steps: 4 });
      assert.equal(await page.locator('#viewport').getAttribute('data-cue-placement'), 'required');
      await page.mouse.up();
    }
    await page.waitForFunction(() =>
      document.querySelector('#viewport')?.dataset.cuePlacement === '',
      undefined, { timeout: 5000 });
    assert.equal(await page.locator('#shots').innerText(), '01',
      'ball-in-hand is not a new shot');
    assert.equal(await page.locator('#viewport').getAttribute('data-placement-candidate'), '');
    await page.waitForFunction(() =>
      document.querySelector('#viewport')?.dataset.cueLocator === 'ready');
    assert.deepEqual(errors, [], config.name + ' browser runtime errors');
    console.log('SNOOKER_BROWSER_' + config.name.toUpperCase() + '_PASS', dimensions);
    await context.close();
  }

  // Short laptop viewport: the main player report showed wasted horizontal
  // gutters on a wide but short browser window. This is a real WebGL check
  // with all six rails/pockets in frame and no controls overlapping the game.
  const laptop = await browser.newContext({
    viewport: { width: 1198, height: 614 }, deviceScaleFactor: 1,
  });
  const laptopPage = await laptop.newPage();
  const laptopErrors = [];
  laptopPage.on('pageerror', (error) => laptopErrors.push(error.message));
  await laptopPage.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });
  await laptopPage.locator('#viewport canvas').waitFor({ state: 'visible' });
  await laptopPage.waitForTimeout(450);
  const compact = await laptopPage.evaluate(() => {
    const rect = (q) => document.querySelector(q).getBoundingClientRect().toJSON();
    return { viewport: rect('#viewport'), header: rect('.topbar'),
      controls: rect('.bottom-panel'), label: rect('.table-label'),
      gameWidth: window.innerWidth };
  });
  assert.ok(compact.viewport.top >= compact.header.bottom - 1,
    'compact laptop playfield must clear brand and scoreboard');
  assert.ok(compact.viewport.bottom <= compact.controls.top + 1,
    'compact controls must not cover the enlarged table: ' + JSON.stringify(compact));
  const compactAspect = compact.viewport.width / compact.viewport.height;
  const compactHH = Math.max(2.51 / TOP_CAMERA_FILL,
    4.75 / (compactAspect * TOP_CAMERA_FILL));
  const tableWidthPx = 9.5 * compact.viewport.height / (2 * compactHH);
  assert.ok(tableWidthPx / compact.gameWidth > 0.60,
    'short laptop table must fill >60% of browser width without zoom/cropping');
  const laptopZoom = laptopPage.locator('#precision-zoom-compact');
  assert.equal(await laptopZoom.isVisible(), true,
    'short 1198×614 laptop must offer zoom off the playfield');
  const shortBounds = await laptopZoom.boundingBox();
  assert.ok(shortBounds.y >= compact.controls.top - 1 &&
      shortBounds.y + shortBounds.height <= compact.controls.bottom + 1,
    'short laptop zoom button stays inside bottom control rail');
  await laptopZoom.click();
  assert.equal(await laptopPage.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
  await laptopZoom.click();
  assert.equal(await laptopPage.locator('#viewport').getAttribute('data-zoom'), 'full');
  assert.equal(await laptopPage.locator('#shots').innerText(), '00');
  const laptopPng = await laptopPage.screenshot({
    path: 'artifacts/snooker-compact-laptop-top.png',
    fullPage: true, animations: 'disabled',
  });
  assert.ok(screenshotShowsFelt(laptopPng, compact.viewport),
    'short laptop table must render real WebGL felt');
  assert.deepEqual(laptopErrors, []);
  console.log('SNOOKER_BROWSER_COMPACT_LAPTOP_PASS',
    { viewport: compact.viewport.height, tableWidth: Math.round(tableWidthPx) });
  await laptop.close();

  // 1814x832 is the player's real screenshot resolution. Without the
  // compact wide-desktop chrome the entire *physical* table was undersized.
  const wide = await browser.newContext({
    viewport: { width: 1814, height: 832 }, deviceScaleFactor: 1,
  });
  const widePage = await wide.newPage();
  const wideErrors = [];
  widePage.on('pageerror', (error) => wideErrors.push(error.message));
  await widePage.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });
  await widePage.locator('#viewport canvas').waitFor({ state: 'visible' });
  await widePage.waitForTimeout(450);
  const wideLayout = await widePage.evaluate(() => {
    const rect = (q) => document.querySelector(q).getBoundingClientRect().toJSON();
    return { viewport: rect('#viewport'), header: rect('.topbar'),
      controls: rect('.bottom-panel'), switcher: rect('.camera-switch'),
      windowWidth: window.innerWidth };
  });
  assert.ok(wideLayout.viewport.top >= wideLayout.header.bottom - 1,
    'wide tabletop must remain below the full header: ' + JSON.stringify({
      tableTop: wideLayout.viewport.top, headerBottom: wideLayout.header.bottom,
    }));
  assert.ok(wideLayout.viewport.bottom <= wideLayout.controls.top + 1,
    'wide tabletop must not hide behind the lower control rail: ' + JSON.stringify({
      tableBottom: wideLayout.viewport.bottom, controlsTop: wideLayout.controls.top,
    }));
  assert.equal(await widePage.locator('.spin-title').isVisible(), false,
    'redundant desktop spin caption must not steal space from the full table');
  assert.ok(wideLayout.viewport.height >= 730,
    'wide landscape should reserve 730px for the real WebGL table');
  const wideAspect = wideLayout.viewport.width / wideLayout.viewport.height;
  const wideHalfHeight = Math.max(2.51 / TOP_CAMERA_FILL,
    4.75 / (wideAspect * TOP_CAMERA_FILL));
  const wideTableWidth = 9.5 * wideLayout.viewport.height / (2 * wideHalfHeight);
  assert.ok(wideTableWidth / wideLayout.windowWidth >= 0.75,
    'wide landscape physical table should fill at least 75% of browser width');
  assert.ok(2 * TABLE.ballRadius * wideTableWidth / 9.5 >= 33,
    'real rendered ball diameter should be at least 33px at 1814x832');
  assert.ok(wideLayout.switcher.left >= (wideLayout.windowWidth + wideTableWidth) / 2,
    'the camera toggle must stay in the side gutter, off the playable table');
  // The real user's 1814x832 desktop: optical close-up must preserve the
  // geometric aim ray, never scale the WebGL canvas or ball physics.
  const rackX = wideLayout.windowWidth / 2 + 2.05 * wideTableWidth / 9.5;
  const rackY = wideLayout.viewport.top + wideLayout.viewport.height / 2;
  await widePage.mouse.move(rackX, rackY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
  const zoom = widePage.locator('#precision-zoom-compact');
  assert.equal(await zoom.isVisible(), true, 'wide desktop offers optical precision in the lower rail');
  assert.equal(await widePage.locator('#precision-zoom').isVisible(), false,
    'panorama must keep the camera selector clear of the larger pocket');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'full');
  await zoom.click();
  assert.equal(await zoom.getAttribute('aria-pressed'), 'true');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'precision');
  assert.equal(await widePage.locator('#shots').innerText(), '00');
  // Probe a real open stretch of the long rail while optical zoom is active.
  // A short neutral-spin rebound hint appears; changing spin removes it,
  // without re-aiming, changing the zoom, or triggering a shot.
  const scale = wideTableWidth / 9.5 * PRECISION_ZOOM;
  const bankProbeX = wideLayout.windowWidth / 2 + (-2.4 + 0.175) * scale;
  const bankProbeY = wideLayout.viewport.top + wideLayout.viewport.height / 2 + 1.2 * scale;
  await widePage.mouse.move(bankProbeX, bankProbeY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimBank === 'z');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-rail'), 'z');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-pocket'), '');
  // A fully unpowered shot cannot even REACH the rail, so both the
  // first-contact marker and bank line must disappear. Restoring power
  // reclassifies the same aim as a genuine straight-rail contact.
  await widePage.locator('#power').evaluate((input) => {
    input.value = '0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await widePage.waitForFunction(() =>
    document.querySelector('#viewport')?.dataset.aimStop === '0.000');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-bank'), '');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-rail'), '',
    'zero power must not announce a physically unreachable cushion');
  await widePage.locator('#power').evaluate((input) => {
    input.value = '55';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimBank === 'z');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-stop'), '');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-rail'), 'z');
  assert.equal(await widePage.locator('#shots').innerText(), '00');
  await widePage.locator('#spin-cycle').click();
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimBank === '');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-rail'), 'z',
    'spin does not change the first physical rail being aimed at');
  await widePage.locator('#spin-cycle').click();
  await widePage.locator('#spin-cycle').click();
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimBank === 'z');
  assert.equal(await widePage.locator('#shots').innerText(), '00',
    'bank hint and spin preview never fire an actual shot');
  const closeRackX = wideLayout.windowWidth / 2 +
    (2.05 + 0.175) * (wideTableWidth / 9.5) * PRECISION_ZOOM;
  await widePage.mouse.move(closeRackX, rackY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
  const targetBeforeWheel = await widePage.locator('#viewport').getAttribute('data-aim-target');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
  await widePage.mouse.wheel(0, -240); // exactly two optical +0.1 steps
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.zoomFactor === '1.6');
  assert.match(await zoom.innerText(), /1,6/);
  assert.equal(await widePage.locator('#shots').innerText(), '00');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-target'),
    targetBeforeWheel, 'wheel never alters intended first contact');
  // Real raycasting uses the new camera zoom, not the previous screen scale.
  const focusAt16 = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'));
  const expectedFocusAt16 = -0.175 + (2.05 + 0.175) * (1 - 1.4 / 1.6);
  assert.ok(Math.abs(focusAt16 - expectedFocusAt16) < 0.005,
    'wheel must actually centre zoom on the cursor world spot: ' + focusAt16);
  const closeRackAt16 = wideLayout.windowWidth / 2 +
    (2.05 - focusAt16) * (wideTableWidth / 9.5) * 1.6;
  assert.ok(Math.abs(closeRackAt16 - closeRackX) < 1,
    'the exact physical target remains beneath the same pixel after zoom');
  // Do not move the mouse: the wheel-out must reverse the SAME world anchor.
  await widePage.mouse.wheel(0, 240);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.zoomFactor === '1.4');
  assert.ok(Math.abs(Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x')) +
    0.175) < 0.005, 'reverse wheel restores camera focus without cumulative drift');
  await widePage.mouse.move(closeRackX, rackY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
  await widePage.mouse.move(closeRackX, rackY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
  await widePage.evaluate(() => document.activeElement?.blur());
  await widePage.keyboard.press('Equal');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.5');
  await widePage.keyboard.press('Minus');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
  // Test both orthographic axes with the cursor on empty felt: world point
  // stays exactly at its pixel location before/after wheel zoom.
  const offX = wideLayout.windowWidth / 2 + 110;
  const offY = rackY + 75;
  await widePage.mouse.move(offX, offY);
  const aimBeforeOffCenterWheel = await widePage.locator('#viewport').getAttribute('data-aim-target');
  const focusZ0 = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-z'));
  await widePage.mouse.wheel(0, -120);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.5');
  const focusZ1 = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-z'));
  assert.ok(focusZ1 > focusZ0 + 0.015, 'off-axis wheel must shift camera on Z as well');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-target'),
    aimBeforeOffCenterWheel, 'off-axis wheel does not aim or fire');
  await widePage.mouse.wheel(0, 120);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
  assert.ok(Math.abs(Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-z')) -
    focusZ0) < 0.005, 'reverse wheel restores Z centre without drift');
  // Large touchpad deltas clamp at 2.2x / 1.2x rather than zooming to infinity.
  // Move the pointer back to the optical centre so these bound checks do not
  // intentionally reframe the entire table.
  await widePage.mouse.move(wideLayout.windowWidth / 2, rackY);
  await widePage.mouse.wheel(0, -2400);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '2.2');
  await widePage.mouse.wheel(0, 2400);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.2');
  await widePage.mouse.wheel(0, -240);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
  await widePage.mouse.move(closeRackX, rackY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
  const zoomPng = await widePage.screenshot({
    path: 'artifacts/snooker-wide-precision-top.png',
    fullPage: true, animations: 'disabled',
  });
  assert.ok(screenshotShowsFelt(zoomPng, wideLayout.viewport),
    'precision must render the true 3D felt, not a CSS-scaled fake');
  const zoomFocus = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'));
  assert.ok(Math.abs(zoomFocus + 0.175) < 0.005, 'zoom centres on the real cue-to-rack segment');
  const aimBeforePan = await widePage.locator('#viewport').getAttribute('data-aim-target');
  // Right-button drag moves the camera (not the cue or the aim vector).
  await widePage.mouse.move(closeRackX, rackY);
  await widePage.mouse.down({ button: 'right' });
  await widePage.mouse.move(closeRackX + 120, rackY + 80, { steps: 6 });
  await widePage.mouse.up({ button: 'right' });
  const movedX = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'));
  const movedZ = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-z'));
  assert.ok(movedX < zoomFocus - 0.5 && movedZ < -0.3,
    'right-button drag should pan the orthographic camera in both axes');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-target'),
    aimBeforePan, 'pan cannot silently change the next shot');
  assert.equal(await widePage.locator('#shots').innerText(), '00');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-panning'), '',
    'drag gesture clears on pointer release');
  const pannedPng = await widePage.screenshot({
    path: 'artifacts/snooker-wide-precision-panned.png',
    fullPage: true, animations: 'disabled',
  });
  assert.ok(screenshotShowsFelt(pannedPng, wideLayout.viewport),
    'panned camera still paints the real billiards table');
  // Shift+arrows are accessible camera movement; ordinary arrows remain
  // the pre-existing fine-aim keys.
  await widePage.evaluate(() => document.activeElement?.blur());
  await widePage.keyboard.press('Shift+ArrowRight');
  const keyboardFocus = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'));
  assert.ok(keyboardFocus > movedX + 0.2, 'Shift+Right pans without re-aiming');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-target'),
    aimBeforePan);
  // Shift must be held before moving the cursor to the drag start:
  // ordinary unmodified mouse hover is intentionally still live aiming.
  await widePage.keyboard.down('Shift');
  await widePage.mouse.move(closeRackX, rackY);
  await widePage.mouse.down({ button: 'left' });
  await widePage.mouse.move(closeRackX + 50, rackY, { steps: 3 });
  await widePage.mouse.up({ button: 'left' });
  await widePage.keyboard.up('Shift');
  assert.ok(Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x')) <
    keyboardFocus - 0.15, 'Shift+left-drag pans without replacing the aim');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-target'),
    aimBeforePan);
  // The raycaster must still target ball 1 at its NEW onscreen location.
  const afterPanFocus = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'));
  const afterPanZ = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-z'));
  const rackAfterPanX = wideLayout.windowWidth / 2 +
    (2.05 - afterPanFocus) * (wideTableWidth / 9.5) * PRECISION_ZOOM;
  const rackAfterPanY = rackY +
    (0 - afterPanZ) * (wideTableWidth / 9.5) * PRECISION_ZOOM;
  await widePage.mouse.move(rackAfterPanX, rackAfterPanY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
  assert.equal(await widePage.locator('#shots').innerText(), '00');
  // Return from manual pan without toggling the optical zoom. The cue and
  // first real target must be reframed, with exact aim/zoom/physics preserved.
  const recover = widePage.locator('#precision-recenter');
  assert.equal(await recover.isVisible(), true);
  const beforeRecenterAim = await widePage.locator('#viewport').getAttribute('data-aim-target');
  const beforeRecenterZoom = await widePage.locator('#viewport').getAttribute('data-zoom-factor');
  await recover.click();
  assert.equal(await recover.isVisible(), false);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'),
    beforeRecenterZoom, 'recenter keeps the chosen optical factor');
  assert.ok(Math.abs(Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x')) +
    0.175) < 0.005);
  assert.ok(Math.abs(Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-z'))) <
    0.005, 'recenter restores true cue/target midpoint in both axes');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-aim-target'),
    beforeRecenterAim, 'camera recovery cannot replace aim');
  assert.equal(await widePage.locator('#shots').innerText(), '00');
  await widePage.evaluate(() => document.activeElement?.blur());
  await widePage.keyboard.press('Shift+ArrowRight');
  assert.equal(await recover.isVisible(), true);
  await widePage.keyboard.press('KeyC');
  assert.equal(await recover.isVisible(), false);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'),
    beforeRecenterZoom);
  await zoom.click();
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'full');
  await zoom.click();
  await widePage.locator('#camera-3d').click();
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'full',
    'changing to 3D restores full-table framing');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-panning'), '',
    'leaving precision for 3D clears the manual pan gesture');
  assert.equal(await widePage.locator('#precision-recenter').isVisible(), false,
    '3D exits manual optical framing instead of retaining recovery controls');
  await widePage.locator('#camera-top').click();
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'full');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'), '0.000',
    'return to top view starts from the actual full-table origin');
  const widePng = await widePage.screenshot({
    path: 'artifacts/snooker-wide-desktop-top.png',
    fullPage: true, animations: 'disabled',
  });
  assert.ok(screenshotShowsFelt(widePng, wideLayout.viewport),
    'enlarged wide desktop must still render real 3D felt');
  await widePage.locator('#mode-solo').click();
  const soloWide = await widePage.evaluate(() => ({
    tabletop: document.querySelector('#viewport').getBoundingClientRect().toJSON(),
    solo: document.querySelector('#solo-status').getBoundingClientRect().toJSON(),
  }));
  assert.ok(soloWide.tabletop.top >= soloWide.solo.bottom - 1,
    'solo challenge status must stay clear of the enlarged table');

  // Real active-shot camera tracking: a new practice rack with a first-hit
  // prediction illuminates the actual target ball only in precision view.
  await widePage.locator('#mode-practice').click();
  // A high-speed rail rebound at maximum optical zoom: if the camera merely
  // eases toward the initial first-contact midpoint, the real cue slips out
  // of view for multiple physics frames. Keep it in the inner safe zone.
  const railX = wideLayout.windowWidth / 2 - 2.4 * wideTableWidth / 9.5;
  const railAimY = rackY + 1.5 * wideTableWidth / 9.5;
  await widePage.mouse.move(railX, railAimY);
  await zoom.click();
  await widePage.evaluate(() => document.activeElement?.blur());
  for (let step = 0; step < 8; step++) await widePage.keyboard.press('Equal');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '2.2');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'), '-2.400');
  await widePage.locator('#power').evaluate((el) => {
    el.value = '100';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await widePage.locator('#strike').click();
  await widePage.waitForFunction(() => document.querySelector('#shots')?.textContent === '01');
  const railSafety = await widePage.evaluate(async () => {
    const view = document.querySelector('#viewport');
    const box = view.getBoundingClientRect();
    const centreY = (box.top + box.bottom) / 2;
    const halfPixels = box.height / 2;
    let maxDistance = 0, maxWorldZ = 0, samples = 0, outside = 0;
    const start = performance.now();
    await new Promise((resolve) => {
      const sample = () => {
        if (view.dataset.cueScreenY) {
          const centreZ = Number(view.dataset.cameraFocusZ);
          const screenY = Number(view.dataset.cueScreenY);
          const fraction = Math.abs(screenY - centreY) / halfPixels;
          maxDistance = Math.max(maxDistance, fraction);
          // The camera projection is linear in top-down view. Reconstruct
          // actual cue z from its real mesh projection and optical scale.
          const halfWorld = 2.51 / 0.965;
          const zoom = Number(view.dataset.zoomFactor);
          const worldZ = centreZ + (screenY - centreY) *
            (halfWorld / zoom) / halfPixels;
          maxWorldZ = Math.max(maxWorldZ, worldZ);
          samples++;
          if (fraction > 0.76) outside++;
        }
        if (performance.now() - start > 2600) resolve();
        else requestAnimationFrame(sample);
      };
      sample();
    });
    return { maxDistance, maxWorldZ, samples, outside };
  });
  assert.ok(railSafety.samples >= 3, 'real moving cue must render on several frames');
  // Chromium/SwiftShader sometimes renders only 3–4 frames in this window.
  // The precise instant of rail impact is proven above in fixed-step physics
  // tests; it must not be guessed from a sparsely sampled screenshot stream.
  // Browser checks independently require actual screen-space movement and
  // that EVERY rendered cue frame remains safely inside the optical view.
  assert.ok(railSafety.maxDistance > 0.12,
    'real WebGL cue must visibly move during the high-power shot: ' +
      JSON.stringify(railSafety));
  assert.equal(railSafety.outside, 0,
    'rail-speed cue must stay within inner 76% of visible top-down viewport: ' +
      JSON.stringify(railSafety));
  console.log('SNOOKER_RAIL_SAFE_VISUAL_PASS', railSafety);
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'precision');
  await widePage.locator('#restart').click();
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'full');
  // Restore original opening-rack target and default 1.4× close-up for
  // the independent halo-vs-no-halo pixel regression below.
  await widePage.mouse.move(rackX, rackY);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.aimTarget === '1');
  await zoom.click();
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.precisionTarget === '1');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom-factor'), '1.4');
  // Pixel-level golden-state contract: both the ivory white and the real
  // amber target halo must be visible in the rendered Chromium PNG.
  const aimedPng = await widePage.screenshot({
    path: 'artifacts/snooker-wide-precision-target-halo.png',
    fullPage: true, animations: 'disabled',
  });
  const cueStart = {
    x: Math.round(wideLayout.windowWidth / 2 +
      (-2.4 + 0.175) * (wideTableWidth / 9.5) * PRECISION_ZOOM),
    y: Math.round(rackY),
  };
  const patchAt = (buffer, x, y, radius) => readPngRgbRect(buffer, {
    x: Math.round(x - radius), y: Math.round(y - radius),
    width: radius * 2 + 1, height: radius * 2 + 1,
  });
  const countIvory = (pixels) => {
    let n = 0;
    for (let i = 0; i < pixels.length; i += 3) {
      if (pixels[i] > 140 && pixels[i + 1] > 137 && pixels[i + 2] > 120 &&
          Math.abs(pixels[i] - pixels[i + 1]) < 85) n++;
    }
    return n;
  };
  const staticIvory = countIvory(patchAt(aimedPng, cueStart.x, cueStart.y, 18));
  assert.ok(staticIvory >= 70,
    'real 3D cue ball must have a legible ivory silhouette in the zoom screenshot: ' + staticIvory);
  const targetX = Math.round(wideLayout.windowWidth / 2 +
    (2.05 + 0.175) * (wideTableWidth / 9.5) * PRECISION_ZOOM);
  // Inspect the actual annulus, not only its uppermost two-pixel edge.
  // The illuminated ring is semi-transparent and its bright segments vary
  // with physical felt shading and SwiftShader anti-aliasing.
  const haloRadius = 38;
  const haloBand = { x: targetX - haloRadius, y: Math.round(rackY) - haloRadius,
    width: haloRadius * 2 + 1, height: haloRadius * 2 + 1 };
  const haloOn = readPngRgbRect(aimedPng, haloBand);
  // Aim diagonally into clear cloth, avoiding the rack: the white travels far
  // enough to exercise a substantial actual camera follow.
  const wideScale = wideTableWidth / 9.5 * PRECISION_ZOOM;
  await widePage.mouse.move(wideLayout.windowWidth / 2 +
    (-1.0 - (-0.175)) * wideScale, rackY + 1.1 * wideScale);
  await widePage.waitForFunction(() => document.querySelector('#viewport')?.dataset.precisionTarget === '');
  const noHaloPng = await widePage.screenshot({
    path: 'artifacts/snooker-wide-precision-no-target-halo.png',
    fullPage: true, animations: 'disabled',
  });
  const haloOff = readPngRgbRect(noHaloPng, haloBand);
  let distinctAmber = 0;
  for (let i = 0; i < haloOn.length; i += 3) {
    const index = i / 3;
    const dx = index % haloBand.width - haloRadius;
    const dy = Math.floor(index / haloBand.width) - haloRadius;
    const distance = Math.hypot(dx, dy);
    if (distance < 21 || distance > 34) continue;
    if (haloOn[i] - haloOff[i] > 30 &&
        haloOn[i] > haloOn[i + 2] * 1.16 &&
        haloOn[i + 1] > haloOn[i + 2] * 1.04) distinctAmber++;
  }
  assert.ok(distinctAmber >= 50,
    'the target halo must produce visible amber pixels (not just a visible mesh): ' +
      distinctAmber);
  const followX0 = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-x'));
  const followZ0 = Number(await widePage.locator('#viewport').getAttribute('data-camera-focus-z'));
  await widePage.locator('#power').evaluate((el) => {
    el.value = '100';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await widePage.locator('#strike').click();
  await widePage.waitForFunction(() => document.querySelector('#shots')?.textContent === '01');
  await widePage.waitForFunction(({ x, z }) => {
    const el = document.querySelector('#viewport');
    return Math.hypot(Number(el?.dataset.cameraFocusX) - x,
      Number(el?.dataset.cameraFocusZ) - z) > 0.25;
  }, { x: followX0, z: followZ0 }, { timeout: 20000 });
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'precision');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-precision-target'), '',
    'the aiming halo must disappear throughout an active rolling stroke');
  // SwiftShader can spend substantial time encoding a full PNG while physics
  // continues to move the cue. Stop scheduling *future* frames only after
  // genuine tracking has happened; let the in-flight RAF paint once more.
  // The frozen camera marker and the compositor screenshot then describe
  // the same real WebGL frame, rather than two different ball positions.
  await widePage.evaluate(() => { window.requestAnimationFrame = () => 0; });
  await widePage.waitForTimeout(120);
  const followPng = await widePage.screenshot({
    path: 'artifacts/snooker-wide-precision-follow-shot.png',
    fullPage: true, animations: 'disabled',
  });
  assert.ok(screenshotShowsFelt(followPng, wideLayout.viewport),
    'the tracked physical shot must keep real WebGL cloth visible');
  // The projected marker is computed from the real cue mesh, but passing CI
  // requires actual bright pixels in its screenshot vicinity. A stale flag,
  // invisible 3D mesh or lost framebuffer cannot satisfy this check.
  const cueScreen = await widePage.locator('#viewport').evaluate((el) => ({
    x: Number(el.dataset.cueScreenX), y: Number(el.dataset.cueScreenY),
    visible: Boolean(el.dataset.cueScreenX && el.dataset.cueScreenY),
  }));
  assert.ok(cueScreen.visible && cueScreen.x > 0 && cueScreen.y > 0,
    'live cue must still project onto the real playing canvas');
  const movingIvory = countIvory(patchAt(followPng, cueScreen.x, cueScreen.y, 38));
  assert.ok(movingIvory >= 65,
    'tracked moving cue must remain legible in real screenshot pixels: ' + movingIvory);
  console.log('SNOOKER_VISUAL_CUE_HALO_PASS',
    { ivory: staticIvory, amber: distinctAmber, movingIvory });
  await widePage.locator('#restart').click();
  assert.equal(await widePage.locator('#viewport').getAttribute('data-zoom'), 'full');
  assert.equal(await widePage.locator('#viewport').getAttribute('data-precision-target'), '');
  assert.deepEqual(wideErrors, [], 'wide desktop browser runtime errors');
  console.log('SNOOKER_BROWSER_WIDE_DESKTOP_PASS',
    { viewport: wideLayout.viewport.height, tableWidth: Math.round(wideTableWidth) });
  await wide.close();
} finally {
  await browser.close();
}
