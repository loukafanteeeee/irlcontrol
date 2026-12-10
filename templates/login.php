<?php /** @var ?string $error */ ?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IRLControl — Sign in</title>
<link rel="stylesheet" href="assets/style.css?v=<?= asset_v() ?>">
<link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
</head>
<body class="auth-body">
<div class="auth-wrap">
  <div class="brand-mark big">IRL</div>
  <h1 class="auth-title">IRL<span class="accent">Control</span></h1>
  <p class="auth-sub">Sign in to your hosted streaming control center.</p>

  <div class="panel auth-panel">
    <div class="panel-body">
      <?php if ($error): ?>
        <div class="form-error"><?= e($error) ?></div>
      <?php endif; ?>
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
</html>
