/* Reproduce the user's dashboard load issue with a real browser. */
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.BROWSER_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`[console.${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));

  await page.goto('http://irlcontrol.loc/login', { waitUntil: 'networkidle2' });
  await page.type('input[name="username"]', 'admin');
  await page.type('input[name="password"]', process.env.PANEL_PASSWORD || '');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2' }).catch(() => {}), page.click('button[type="submit"]')]);

  await new Promise((r) => setTimeout(r, 7000)); // boot + a few polls

  const state = await page.evaluate(() => ({
    url: location.href,
    bootOverlayExists: !!document.getElementById('boot'),
    connLabel: document.getElementById('conn-label')?.textContent,
    pillStream: document.getElementById('pill-stream')?.textContent,
    ingestRows: document.getElementById('ingest-rows')?.innerText?.slice(0, 160),
    bitrate: document.getElementById('st-bitrate')?.textContent,
    chartChildren: document.getElementById('bitrate-chart')?.innerHTML?.length,
    previewImgHidden: document.getElementById('preview-img')?.hidden,
    demoBannerHidden: document.getElementById('demo-banner')?.hidden,
  }));

  console.log('=== PAGE STATE ===');
  console.log(JSON.stringify(state, null, 2));
  console.log('=== CONSOLE/PAGE ERRORS ===');
  console.log(errors.length ? errors.join('\n') : '(none)');
  await page.screenshot({ path: process.env.TEMP + '\\irl_dash.png' });
  await browser.close();
})().catch((e) => { console.error('SCRIPT FAILED:', e.message); process.exit(1); });
