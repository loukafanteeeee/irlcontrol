<?php /** Layout shell. Vars: $page, $user, $csrf, $contentTemplate */ ?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf-token" content="<?= e($csrf) ?>">
<title>IRLControl — <?= e(ucfirst($page)) ?></title>
<link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
<link rel="stylesheet" href="assets/style.css?v=<?= asset_v() ?>">
</head>
<body data-page="<?= e($page) ?>" data-username="<?= e($user['username'] ?? '') ?>">
<header class="topbar">
  <div class="topbar-inner">
    <button class="icon-btn mobile-only" id="nav-toggle" aria-label="Menu"><?= icon('menu', 20) ?></button>
    <a class="brand" href="/">
      <span class="brand-mark">IRL</span><span class="brand-name">Control</span>
    </a>
    <nav class="nav desktop-only" id="nav">
      <a href="/" class="<?= $page === 'dashboard' ? 'active' : '' ?>">Dashboard</a>
      <a href="/ingests" class="<?= $page === 'ingests' ? 'active' : '' ?>">Ingests</a>
      <a href="/scenes" class="<?= $page === 'scenes' ? 'active' : '' ?>">OBS Scenes</a>
      <a href="/remote" class="<?= $page === 'remote' ? 'active' : '' ?>">Remote OBS</a>
      <a href="/files" class="<?= $page === 'files' ? 'active' : '' ?>">File Manager</a>
      <a href="/settings" class="<?= $page === 'settings' ? 'active' : '' ?>">Settings</a>
    </nav>
    <div class="topbar-right">
      <span class="pill pill-muted realtime-pill" id="conn-pill" title="Connection between your browser and the IRLControl server">
        <span class="dot" id="conn-dot"></span><span id="conn-label">Connecting…</span>
      </span>
      <a class="btn btn-ghost btn-danger-text" href="#" id="logout-btn" title="Sign out"><?= icon('logout', 15) ?><span class="desktop-only">&nbsp;Logout</span></a>
    </div>
  </div>
</header>

<div class="drawer-backdrop" id="nav-backdrop" hidden></div>
<aside class="drawer mobile-only" id="nav-drawer" hidden>
  <div class="drawer-head"><span class="brand-mark small">IRL</span><span class="drawer-title">Control</span><button class="icon-btn" id="nav-close"><?= icon('x', 18) ?></button></div>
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
<?php include $contentTemplate; ?>
</main>

<footer class="statusbar" id="statusbar" hidden>
  <div class="statusbar-inner" id="statusbar-pills"></div>
</footer>

<script src="assets/app.js?v=<?= asset_v() ?>"></script>
<?php if (in_array($page, ['files', 'settings'], true)): ?>
<script src="assets/<?= $page ?>.js?v=<?= asset_v() ?>"></script>
<?php endif; ?>
</body>
</html>
