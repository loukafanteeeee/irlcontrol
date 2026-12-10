<?php
declare(strict_types=1);

/**
 * Vercel entry point — the PHP runtime invokes this file for every request.
 * All requests are rewritten here (see vercel.json); the front controller
 * resolves pages and API routes from REQUEST_URI.
 */
require dirname(__DIR__) . '/public/index.php';
