/**
 * static/js/icons.js
 * Curated Solar Observatory SVG icon set for EcoGrid.
 * Unified 24x24 viewBox, 1.75px stroke, rounded caps/joins, subtle layered depth.
 */

(function (global) {
  "use strict";

  const PATHS = {
    // Custom Solar Observatory brand mark (sun + faint corona + horizon arc)
    observatory:
      '<circle cx="12" cy="11" r="3.8"/>' +
      '<circle cx="12" cy="11" r="7.4" opacity="0.38" stroke-dasharray="2 2.6"/>' +
      '<path d="M4.5 19.5c2.4-1.4 4.9-2 7.5-2s5.1.6 7.5 2"/>',

    // Radiant sunburst for Sunshine lens
    sun:
      '<circle cx="12" cy="12" r="4.2"/>' +
      '<path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.28 5.28l1.56 1.56M17.16 17.16l1.56 1.56M18.72 5.28l-1.56 1.56M6.84 17.16l-1.56 1.56"/>',

    // Two-layer atmospheric sky cloud deck for Cloud Cover lens
    cloud:
      '<path d="M15.4 9.6a3.4 3.4 0 0 0-5.9-1.6" opacity="0.45"/>' +
      '<path d="M17.5 19H8.8a4.7 4.7 0 0 1-.4-9.38A5.4 5.4 0 0 1 18.9 10.7a3.8 3.8 0 0 1-1.4 8.3Z"/>',

    // Precision thermometer with scale ticks and bulb core for Temperature lens
    thermometer:
      '<path d="M13 14.26V4.5a2 2 0 1 0-4 0v9.76a4 4 0 1 0 4 0Z"/>' +
      '<circle cx="11" cy="17.4" r="1.4" fill="currentColor" stroke="none"/>' +
      '<path d="M11 16v-5.5"/>' +
      '<path d="M16.2 6h2.3M16.2 9.5h1.8M16.2 13h2.3" opacity="0.6"/>',

    // Organic topographic contour loops for Isolines toggle
    isolines:
      '<path d="M5.4 16.4C3.5 12.9 4.6 7.4 9 5.4s9.4.6 10.4 5c1 4-2 8.4-6.4 8.9s-5.9-.4-7.6-2.9Z"/>' +
      '<path d="M8.6 15c-.9-2 .2-4.9 2.5-5.7 2.4-.8 5 .8 5.3 3.2.3 2.4-1.4 4.5-4 4.6-1.9.1-3-.8-3.8-2.1Z"/>' +
      '<circle cx="12.4" cy="13" r="1.15" fill="currentColor" stroke="none" opacity="0.8"/>',

    // Split sunlit/night globe for Day/Night terminator toggle
    terminator:
      '<circle cx="12" cy="12" r="9"/>' +
      '<path d="M12 3a9 9 0 0 1 0 18c2.5-2.3 3.6-5.5 3.6-9S14.5 5.3 12 3Z" fill="currentColor" fill-opacity="0.22"/>' +
      '<path d="M3.7 9.5h8.1M3.7 14.5h8.1" opacity="0.42"/>',

    // 3D wireframe globe for Globe / Flat projection toggle
    globe:
      '<circle cx="12" cy="12" r="9.2"/>' +
      '<ellipse cx="12" cy="12" rx="4.2" ry="9.2"/>' +
      '<path d="M3.4 9h17.2M3.4 15h17.2"/>',

    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    bookmark: '<path d="M18.5 21 12 16.8 5.5 21V5.2A2.2 2.2 0 0 1 7.7 3h8.6a2.2 2.2 0 0 1 2.2 2.2V21Z"/>',
    save:
      '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/>' +
      '<path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    "chevron-down": '<path d="m6 9 6 6 6-6"/>',
    "chevron-up": '<path d="m18 15-6-6-6 6"/>',
    bolt: '<path d="M13 2 3 14h8.5l-1 8L21 10h-8.5L13 2Z"/>',
    dollar: '<path d="M12 2v20"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
    snowflake: '<line x1="2" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="22"/><path d="m20 16-4-4 4-4"/><path d="m4 8 4 4-4 4"/><path d="m16 4-4 4-4-4"/><path d="m8 20 4-4 4 4"/>',
    compare: '<path d="M3 3v18h18"/><path d="M8 17V9"/><path d="M13 17V5"/><path d="M18 17v-3"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
    calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
    play: '<polygon points="7.5 4.5 19 12 7.5 19.5 7.5 4.5" fill="currentColor"/>',
    pause: '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5 5.5 5.5 0 0 0 9.5 20H13"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    roof: '<path d="M3 10.5 12 4l9 6.5"/><path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/><path d="M9 20v-5h6v5"/>',
    compass: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
    sunrise: '<path d="M12 2v8"/><path d="m4.93 10.93 1.41 1.41"/><path d="M2 18h2"/><path d="M20 18h2"/><path d="m19.07 10.93-1.41 1.41"/><path d="M22 22H2"/><path d="m8 6 4-4 4 4"/><path d="M16 18a4 4 0 0 0-8 0"/>',
    sunset: '<path d="M12 10V2"/><path d="m4.93 10.93 1.41 1.41"/><path d="M2 18h2"/><path d="M20 18h2"/><path d="m19.07 10.93-1.41 1.41"/><path d="M22 22H2"/><path d="m16 6-4 4-4-4"/><path d="M16 18a4 4 0 0 0-8 0"/>',
  };

  function iconSvg(name, size = 16, className = "") {
    const inner = PATHS[name] || PATHS.sun;
    const cls = className ? ` class="eco-icon ${className}"` : ' class="eco-icon"';
    return `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  }

  global.EcoIcons = {
    svg: iconSvg,
    has(name) {
      return Boolean(PATHS[name]);
    },
  };
})(window);
