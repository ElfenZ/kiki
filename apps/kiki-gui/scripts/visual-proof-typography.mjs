/** Proportions at browser CSS zoom, against the context fixture and settings navigation. */
export function createTypographyWalker({ page, shot, selectSession, webUrl, fixtureUrl, fixtureToken }) {
  return async function walk() {
    const failures = [];
    await selectSession('Fixture: context ring');
    await page.locator('[data-view-menu-toggle]').click();
    await page.locator('[data-view-menu] [data-group-by="workspace"]').click();
    await page.keyboard.press('Escape');
    await page.locator('[data-session-group-header] [data-session-group]').first().waitFor();
    const input = page.locator('[data-composer-variant="main"] [data-composer-input], textarea[data-composer]').first();
    await page.locator('[data-context-meter]').first().waitFor();
    await page.addStyleTag({ content: '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }' });
    await input.fill('Typography proof');
    await input.press('Control+Enter');
    await page.locator('[data-composer-variant="main"] [data-icon="stop"]').first().waitFor({ timeout: 15000 });
    for (const zoom of [1, 1.25, 1.4]) {
      await page.evaluate((value) => { document.documentElement.style.zoom = value === 1 ? '' : String(value); }, zoom);
      await page.waitForSelector('.kiki-prose .kiki-md h3', { timeout: 15000 });
      const values = await page.evaluate((zoom) => {
        const required = (selector) => {
          const node = document.querySelector(selector);
          if (!node) throw new Error(`missing ${selector}`);
          return node;
        };
        const ratio = (selector) => {
          const svg = required(selector);
          const button = svg.closest('button');
          const mark = svg.querySelector('path, rect');
          if (!button || !mark) throw new Error(`missing button or mark: ${selector}`);
          return mark.getBoundingClientRect().width / button.getBoundingClientRect().height;
        };
        const gate = required('[data-mode-select] > button [data-icon="gate"]');
        const label = gate.parentElement.querySelector('span');
        // A 1em probe inherits the adjacent 13px label's font size and zoom.
        // Pair drawn line icons with CJK ink height (approximately 0.88em):
        // their lighter visual weight needs equal height to avoid looking small.
        // The 0.90–1.10 range rejects the previous 14px icon (about 0.887).
        const em = document.createElement('span');
        em.style.cssText = 'position:absolute;display:block;width:1em;height:1em;visibility:hidden';
        label.appendChild(em);
        const shield = gate.querySelector('path').getBoundingClientRect().height / (0.88 * em.getBoundingClientRect().height);
        em.remove();
        const meter = required('[data-context-meter]').getBoundingClientRect();
        const stop = required('[data-composer-variant="main"] button [data-icon="stop"]').closest('button').getBoundingClientRect();
        const send = required('[data-send-timing-root] [data-icon="arrowRight"]').closest('button').getBoundingClientRect();
        const text = label.getBoundingClientRect();
        const group = required('[data-session-group-header] [data-session-group]');
        const title = required('[data-session-title]');
        return {
          send: ratio('[data-send-timing-root] [data-icon="arrowRight"]'),
          stop: ratio('[data-composer-variant="main"] button [data-icon="stop"]'),
          shield,
          meterGap: (stop.left - meter.right) / zoom,
          buttonGap: (send.left - stop.right) / zoom,
          centerDelta: Math.abs((stop.top + stop.bottom - text.top - text.bottom) / 2) / zoom,
          sidebarGroup: parseFloat(getComputedStyle(group).fontSize),
          sidebarTitle: parseFloat(getComputedStyle(title).fontSize),
          proseFont: getComputedStyle(required('.kiki-prose:has(.kiki-md h3)')).fontFamily,
          proseHeadingFont: getComputedStyle(required('.kiki-prose .kiki-md h3')).fontFamily,
        };
      }, zoom);
      console.log(`[typography] zoom=${zoom} ${JSON.stringify(values)}`);
      for (const key of ['send', 'stop']) {
        if (values[key] < 0.30 || values[key] > 0.45) failures.push(`zoom=${zoom} ${key} ratio out of range: ${values[key]}`);
      }
      if (values.proseFont !== values.proseHeadingFont) failures.push(`zoom=${zoom} reply heading font differs`);
      if (values.meterGap < 8 || values.buttonGap < 6 || values.centerDelta > 1) failures.push(`zoom=${zoom} spacing: ${JSON.stringify(values)}`);
      if (values.shield < 0.90 || values.shield > 1.10) failures.push(`zoom=${zoom} shield ratio out of range: ${values.shield}`);
      if (values.sidebarGroup < values.sidebarTitle) failures.push(`zoom=${zoom} sidebar hierarchy: ${JSON.stringify(values)}`);
      await shot(`typography-${String(zoom).replace('.', '-')}`);
    }
    await page.goto(`${webUrl}/settings/agents?server=${encodeURIComponent(fixtureUrl())}&token=${fixtureToken}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-settings-nav-group] [data-settings-nav-leaf]', { timeout: 15000 });
    for (const zoom of [1, 1.25, 1.4]) {
      await page.evaluate((value) => { document.documentElement.style.zoom = value === 1 ? '' : String(value); }, zoom);
      const values = await page.evaluate((zoom) => {
        const item = document.querySelector('[data-settings-nav-group] [data-settings-nav-leaf]:not([aria-current])');
        const group = item?.closest('[data-settings-nav-group]')?.querySelector(':scope > p');
        if (!group || !item || !group.getBoundingClientRect().height || !item.getBoundingClientRect().height) throw new Error('settings navigation is not visible');
        const heading = document.querySelector('[data-settings-card] h2.font-display');
        if (!heading) throw new Error('missing SectionCard heading');
        const root = document.documentElement;
        const original = root.style.getPropertyValue('--font-sans');
        const bodyFont = getComputedStyle(document.body).fontFamily;
        const headingFont = getComputedStyle(heading).fontFamily;
        root.style.setProperty('--font-sans', "'Microsoft YaHei', sans-serif");
        const customHeading = getComputedStyle(heading).fontFamily;
        const explicitDisplay = root.style.getPropertyValue('--font-display');
        root.style.setProperty('--font-display', 'Georgia, serif');
        const explicitHeading = getComputedStyle(heading).fontFamily;
        if (explicitDisplay) root.style.setProperty('--font-display', explicitDisplay); else root.style.removeProperty('--font-display');
        if (original) root.style.setProperty('--font-sans', original); else root.style.removeProperty('--font-sans');
        const gs = getComputedStyle(group); const is = getComputedStyle(item);
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        const luminance = (color) => {
          context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
          const channels = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
          return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
        };
        const gl = luminance(gs.color); const il = luminance(is.color);
        const probe = document.createElement('span'); probe.style.color = 'var(--color-ink-soft)'; group.appendChild(probe);
        const softColor = getComputedStyle(probe).color; probe.remove();
        return {
          group: parseFloat(gs.fontSize), item: parseFloat(is.fontSize), bodyFont, headingFont, customHeading, explicitDisplay, explicitHeading,
          groupColor: gs.color, itemColor: is.color, softColor,
          contrast: (Math.max(gl, il) + 0.05) / (Math.min(gl, il) + 0.05),
          groupWeight: Number(gs.fontWeight), itemWeight: Number(is.fontWeight),
          groupLeft: (group.getBoundingClientRect().left + parseFloat(gs.paddingLeft) * zoom) / zoom,
          itemLeft: item.querySelector('span').getBoundingClientRect().left / zoom,
        };
      }, zoom);
      console.log(`[typography] zoom=${zoom} settings=${JSON.stringify(values)}`);
      if ((!values.explicitDisplay || values.explicitDisplay === 'var(--font-sans)') && (values.bodyFont !== values.headingFont || !/^['\"]?Microsoft YaHei['\"]?(?:,|$)/i.test(values.customHeading))) failures.push(`zoom=${zoom} default interface heading font: ${JSON.stringify(values)}`);
      if (values.explicitHeading !== 'Georgia, serif') failures.push(`zoom=${zoom} explicit skin heading font: ${JSON.stringify(values)}`);
      if (values.group < values.item || values.groupColor === values.softColor || values.contrast < 1.15 || values.groupWeight <= values.itemWeight || values.itemLeft - values.groupLeft < 10) failures.push(`zoom=${zoom} settings hierarchy: ${JSON.stringify(values)}`);
      if (zoom === 1.25) await shot('typography-settings-1-25');
    }
    if (failures.length > 0) throw new Error(failures.join('\n'));
  };
}
