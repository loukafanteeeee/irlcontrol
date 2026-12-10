<?php /** @var array $errors */ ?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IRLControl — Setup</title>
<link rel="stylesheet" href="assets/style.css?v=<?= asset_v() ?>">
<link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
</head>
<body class="auth-body">
<div class="auth-wrap">
  <div class="brand-mark big">IRL</div>
  <h1 class="auth-title">IRL<span class="accent">Control</span></h1>
  <p class="auth-sub">First run — create the admin account for this hosted control panel.</p>

  <div class="panel auth-panel">
    <div class="panel-body">
      <?php if ($errors): ?>
        <div class="form-error"><?= e(implode(' ', $errors)) ?></div>
      <?php endif; ?>
      <form method="post" action="/setup" autocomplete="off">
        <label class="field"><span>Admin username</span>
          <input class="input" name="username" required autofocus pattern="[a-zA-Z0-9_.\-]{3,32}" placeholder="admin">
        </label>
        <label class="field"><span>Password (min 10 characters)</span>
          <input class="input" type="password" name="password" required minlength="10">
        </label>
        <label class="field"><span>Confirm password</span>
          <input class="input" type="password" name="confirm" required minlength="10">
        </label>
        <button class="btn btn-green btn-block" type="submit">Create account &amp; continue</button>
      </form>
      <p class="hint mt"><?= icon('lock', 13) ?> Passwords are stored hashed (bcrypt) in MySQL. All connections are cookie-session based (HttpOnly, SameSite=Strict).</p>
    </div>
  </div>
</div>
</body>
</html>
