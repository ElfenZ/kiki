/**
 * Font and room-row proof for the tag-era visual runner. The current runner
 * supplies one isolated page per theme/width job, so this walker checks the
 * active room rows and the appearance font contract without creating a second
 * browser context.
 */
export function createFontRoomTradeoffsWalker({ page, shot, webUrl, fixtureUrl, fixtureToken, view }) {
  return async function walk() {
    const query = `server=${encodeURIComponent(fixtureUrl())}&token=${fixtureToken}`;
    await page.goto(`${webUrl}/new?${query}`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-session-sidebar]').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(250);

    const roomReadings = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-room-row]')];
      return rows.map((row) => ({
        id: row.getAttribute('data-room-row'),
        times: row.querySelectorAll('[data-room-time], [data-room-time-touch]').length,
        visibleTimes: [...row.querySelectorAll('[data-room-time], [data-room-time-touch]')]
          .filter((el) => getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().height > 0).length,
      }));
    });
    console.log(`[font-room] ${view.theme}/${view.width} ${JSON.stringify(roomReadings)}`);
    for (const row of roomReadings) {
      if (row.times !== 1 || row.visibleTimes !== 1) {
        throw new Error(`room ${row.id} must expose one readable timestamp: ${JSON.stringify(row)}`);
      }
    }
    await shot(`font-room-${view.theme}-${view.width}`);

    await page.goto(`${webUrl}/settings/appearance?${query}`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-settings-card] h2.font-display').first().waitFor({ timeout: 15_000 });
    const fonts = await page.evaluate(async () => {
      const { applySkinVariables, variantToCssVariables } = await import('/src/lib/skins/apply.ts');
      const heading = document.querySelector('[data-settings-card] h2.font-display');
      if (!(heading instanceof HTMLElement)) throw new Error('missing appearance heading');
      applySkinVariables(document.documentElement, variantToCssVariables(null, { fontSans: 'Arial, sans-serif' }));
      const defaults = { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(heading).fontFamily };
      applySkinVariables(document.documentElement, variantToCssVariables({ fonts: { display: 'Georgia, serif' } }, { fontSans: 'Arial, sans-serif' }));
      const explicit = { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(heading).fontFamily };
      return { defaults, explicit };
    });
    console.log(`[font-room] fonts=${JSON.stringify(fonts)}`);
    if (fonts.defaults.body !== fonts.defaults.heading) throw new Error(`default heading must follow interface font: ${JSON.stringify(fonts)}`);
    if (fonts.explicit.body !== 'Arial, sans-serif' || fonts.explicit.heading !== 'Georgia, serif') {
      throw new Error(`explicit skin font roles did not stay separate: ${JSON.stringify(fonts)}`);
    }
    await shot(`font-room-appearance-${view.theme}-${view.width}`);
  };
}
