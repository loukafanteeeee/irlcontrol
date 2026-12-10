<?php /** Full ingest cards with 60-s charts. */ ?>
<div class="page-head">
  <h1>Ingests</h1>
  <p class="muted">Only <b>measured</b> values are shown. When a metric cannot be measured (source unreachable), it is displayed as “—” with an explanation — never guessed.</p>
</div>

<div class="info-banner"><?= icon('alert', 15) ?>
  <div>Sources: <b>network interface</b> (SNMP counters from the streaming PC — agent-free), <b>OBS output</b> (obs-websocket), or <b>RTMP stats</b> (HTTP endpoint, must be reachable from this server). Configure them in <a href="/settings">Settings → Ingests</a>.</div>
</div>

<div class="grid grid-ingests" id="ingest-cards">
  <div class="muted center pad">Waiting for the first poll…</div>
</div>
