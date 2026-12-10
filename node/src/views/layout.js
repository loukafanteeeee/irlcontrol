/** Layout shell + auth pages (ports of templates/*.php). */
import { icon } from '../icons.js';
import { e, assetV } from '../render.js';

/** $page, $user, $csrf, content HTML */
export function layout(page, user, csrf, content) {
    const navItem = (href, label, key) =>
        `<a href="${href}" class="${page === key ? 'active' : ''}">${label}</a>`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf-token" content="${e(csrf)}">
<title>IRLControl — ${e(page.charAt(0).toUpperCase() + page.slice(1))}</title>
<link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
<link rel="stylesheet" href="assets/style.css?v=${assetV()}">
</head>
<body data-page="${e(page)}" data-username="${e(user?.username ?? '')}">
<header class="topbar">
  <div class="topbar-inner">
    <button class="icon-btn mobile-only" id="nav-toggle" aria-label="Menu">${icon('menu', 20)}</button>
    <a class="brand" href="/">
      <span class="brand-mark">IRL</span><span class="brand-name">Control</span>
    </a>
    <nav class="nav desktop-only" id="nav">
      ${navItem('/', 'Dashboard', 'dashboard')}
      ${navItem('/ingests', 'Ingests', 'ingests')}
      ${navItem('/scenes', 'OBS Scenes', 'scenes')}
      ${navItem('/remote', 'Remote OBS', 'remote')}
      ${navItem('/files', 'File Manager', 'files')}
      ${navItem('/settings', 'Settings', 'settings')}
    </nav>
    <div class="topbar-right">
      <span class="pill pill-muted realtime-pill" id="conn-pill" title="Connection between your browser and the IRLControl server">
        <span class="dot" id="conn-dot"></span><span id="conn-label">Connecting…</span>
      </span>
      <a class="btn btn-ghost btn-danger-text" href="#" id="logout-btn" title="Sign out">${icon('logout', 15)}<span class="desktop-only">&nbsp;Logout</span></a>
    </div>
  </div>
</header>

<div class="drawer-backdrop" id="nav-backdrop" hidden></div>
<aside class="drawer mobile-only" id="nav-drawer" hidden>
  <div class="drawer-head"><span class="brand-mark small">IRL</span><span class="drawer-title">Control</span><button class="icon-btn" id="nav-close">${icon('x', 18)}</button></div>
  <nav class="drawer-nav">
    <a href="/">Dashboard</a><a href="/ingests">Ingests</a><a href="/scenes">OBS Scenes</a>
    <a href="/remote">Remote OBS</a><a href="/files">File Manager</a><a href="/settings">Settings</a>
  </nav>
</aside>

<main class="main">
<div class="demo-banner" id="demo-banner" hidden>
  <b>DEMO MODE</b> — everything on this page is simulated (fake OBS + fake PC). No real device is being contacted.
  <button class="btn btn-dark btn-sm" id="demo-exit">Exit demo</button>
</div>
${content}
</main>

<footer class="statusbar" id="statusbar" hidden>
  <div class="statusbar-inner" id="statusbar-pills"></div>
</footer>

<script src="assets/app.js?v=${assetV()}"></script>
${['files', 'settings'].includes(page) ? `<script src="assets/${page}.js?v=${assetV()}"></script>` : ''}
</body>
</html>`;
}

export function setupPage(errors) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IRLControl — Setup</title>
<link rel="stylesheet" href="assets/style.css?v=${assetV()}">
<link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
</head>
<body class="auth-body">
<div class="auth-wrap">
  <div class="brand-mark big">IRL</div>
  <h1 class="auth-title">IRL<span class="accent">Control</span></h1>
  <p class="auth-sub">First run — create the admin account for this hosted control panel.</p>

  <div class="panel auth-panel">
    <div class="panel-body">
      ${errors.length ? `<div class="form-error">${e(errors.join(' '))}</div>` : ''}
      <form method="post" action="/setup" autocomplete="off">
        <label class="field"><span>Admin username</span>
          <input class="input" name="username" required autofocus pattern="[a-zA-Z0-9_.\\-]{3,32}" placeholder="admin">
        </label>
        <label class="field"><span>Password (min 10 characters)</span>
          <input class="input" type="password" name="password" required minlength="10">
        </label>
        <label class="field"><span>Confirm password</span>
          <input class="input" type="password" name="confirm" required minlength="10">
        </label>
        <button class="btn btn-green btn-block" type="submit">Create account &amp; continue</button>
      </form>
      <p class="hint mt">${icon('lock', 13)} Passwords are stored hashed (bcrypt) in MySQL. All connections are cookie-session based (HttpOnly, SameSite=Strict).</p>
    </div>
  </div>
</div>
</body>
</html>`;
}

export function loginPage(error) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IRLControl — Sign in</title>
<link rel="stylesheet" href="assets/style.css?v=${assetV()}">
<link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
</head>
<body class="auth-body">
<div class="auth-wrap">
  <div class="brand-mark big">IRL</div>
  <h1 class="auth-title">IRL<span class="accent">Control</span></h1>
  <p class="auth-sub">Sign in to your hosted streaming control center.</p>

  <div class="panel auth-panel">
    <div class="panel-body">
      ${error ? `<div class="form-error">${e(error)}</div>` : ''}
      <form method="post" action="/login" autocomplete="off">
        <label class="field"><span>Username</span>
          <input class="input" name="username" required autofocus autocomplete="username">
        </label>
        <label class="field"><span>Password</span>
          <input class="input" type="password" name="password" required autocomplete="current-password">
        </label>
        <button class="btn btn-green btn-block" type="submit">Sign in</button>
      </form>
    </div>
  </div>
</div>
</body>
</html>`;
}
