/** HTML escaping + render helpers (ports of the PHP view helpers). */

/** htmlspecialchars equivalent (ENT_QUOTES). */
export function e(s) {
    return String(s ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

/** Version tag for asset cache-busting — bump when CSS/JS changes. */
export function assetV() {
    return '6';
}

export function nowSec() {
    return Math.floor(Date.now() / 1000);
}

export function microtime() {
    return Date.now() / 1000;
}
