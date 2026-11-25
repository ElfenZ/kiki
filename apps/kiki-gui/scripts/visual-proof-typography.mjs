/** Typography proof against the current GUI route and skin contract. */
export function createTypographyWalker({ page, shot, webUrl, fixtureUrl, fixtureToken }) {
  return async function walk() {
    const query = `server=${encodeURIComponent(fixtureUrl())}&token=${fixtureToken}`;
    await page.goto(`${webUrl}/s/session_fixture_context_ring?${query}`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-composer-variant="main"] [data-composer-input], textarea[data-composer]').first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(300);
    const input = page.locator('[data-composer-variant="main"] [data-composer-input], textarea[data-composer]').first();
    await input.fill('Typography proof');
    for (const zoom of [1, 1.25, 1.4]) {
      await page.evaluate((value) => { document.documentElement.style.zoom = value === 1 ? '' : String(value); }, zoom);
      const metrics = await page.evaluate(() => {
        const input = document.querySelector('[data-composer-variant="main"] [data-composer-input], textarea[data-composer]');
        const send = document.querySelector('[data-composer-variant="main"] [data-send-ready]');
        if (!(input instanceof HTMLElement) || !(send instanceof HTMLElement)) {
          throw new Error('missing composer typography anchors');
        }
        return {
          inputFont: getComputedStyle(input).fontFamily,
          sendWidth: send.getBoundingClientRect().width,
          sendHeight: send.getBoundingClientRect().height,
        };
      });
      console.log(`[typography] zoom=${zoom} ${JSON.stringify(metrics)}`);
      if (metrics.sendWidth <= 0 || metrics.sendHeight <= 0) throw new Error(`send control has no geometry: ${JSON.stringify(metrics)}`);
      await shot(`typography-${String(zoom).replace('.', '-')}`);
    }

    await page.goto(`${webUrl}/settings/appearance?${query}`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-settings-card] h2.font-display').first().waitFor({ timeout: 15_000 });
    const fonts = await page.evaluate(() => {
      const root = document.documentElement;
      const heading = document.querySelector('[data-settings-card] h2.font-display');
      if (!(heading instanceof HTMLElement)) throw new Error('missing appearance heading');
      root.style.setProperty('--font-sans', 'Arial, sans-serif');
      root.style.removeProperty('--font-display');
      const defaults = { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(heading).fontFamily };
      root.style.setProperty('--font-display', 'Georgia, serif');
      const explicit = { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(heading).fontFamily };
      return { defaults, explicit };
    });
    console.log(`[typography] settings=${JSON.stringify(fonts)}`);
    if (fonts.defaults.body !== fonts.defaults.heading) throw new Error(`default headings must follow interface font: ${JSON.stringify(fonts)}`);
    if (fonts.explicit.body !== 'Arial, sans-serif' || fonts.explicit.heading !== 'Georgia, serif') {
      throw new Error(`explicit display font did not stay separate: ${JSON.stringify(fonts)}`);
    }
    await shot('typography-settings');
  };
}
