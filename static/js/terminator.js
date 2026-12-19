/**
 * static/js/terminator.js
 * Computes the Earth's real-time solar day/night terminator polygon (GeoJSON)
 * from the current UTC timestamp, with zero external dependencies.
 */

(function (global) {
  "use strict";

  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;

  /**
   * Compute approximate subsolar latitude (declination) and longitude (GHA)
   * accurate to < 0.25 deg for solar visualization.
   */
  function getSubsolarPoint(date = new Date()) {
    const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 1, 0, 0, 0);
    const dayMs = date.getTime() - startOfYear;
    const dayOfYear = dayMs / 86400000;

    // Fractional year (radians)
    const gamma = ((2 * Math.PI) / 365.2422) * (dayOfYear - 0.5);

    // Solar declination (radians)
    const decl =
      0.006918 -
      0.399912 * Math.cos(gamma) +
      0.070257 * Math.sin(gamma) -
      0.006758 * Math.cos(2 * gamma) +
      0.000907 * Math.sin(2 * gamma) -
      0.002697 * Math.cos(3 * gamma) +
      0.00148 * Math.sin(3 * gamma);

    // Equation of time (minutes)
    const eqTime =
      229.18 *
      (0.000075 +
        0.001868 * Math.cos(gamma) -
        0.032077 * Math.sin(gamma) -
        0.014615 * Math.cos(2 * gamma) -
        0.040849 * Math.sin(2 * gamma));

    const utcMinutes =
      date.getUTCHours() * 60 +
      date.getUTCMinutes() +
      date.getUTCSeconds() / 60;

    // Subsolar longitude in [-180, 180]
    let subLon = 180 - (utcMinutes + eqTime) / 4;
    subLon = ((((subLon + 180) % 360) + 360) % 360) - 180;

    return { lat: decl * DEG, lon: subLon };
  }

  /**
   * Build a GeoJSON FeatureCollection with:
   *   - "night" polygon covering the unlit hemisphere (-180..180)
   *   - "twilight" LineString along the solar terminator arc
   */
  function buildTerminatorGeoJSON(date = new Date()) {
    const { lat: sunLat, lon: sunLon } = getSubsolarPoint(date);
    // Avoid exact tan(0) singularity on equinoxes
    const safeLat = Math.abs(sunLat) < 0.08 ? (sunLat >= 0 ? 0.08 : -0.08) : sunLat;
    const tanDec = Math.tan(safeLat * RAD);

    const lineCoords = [];
    for (let lon = -180; lon <= 180; lon += 2) {
      const hourAngle = (lon - sunLon) * RAD;
      const latRad = Math.atan(-Math.cos(hourAngle) / tanDec);
      const latClamped = Math.max(-89.5, Math.min(89.5, latRad * DEG));
      lineCoords.push([lon, Number(latClamped.toFixed(3))]);
    }

    // Close polygon around the polar night hemisphere
    const nightPole = safeLat >= 0 ? -89.5 : 89.5;
    const polyCoords = [
      ...lineCoords,
      [180, nightPole],
      [-180, nightPole],
      lineCoords[0],
    ];

    return {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { kind: "night" },
          geometry: {
            type: "Polygon",
            coordinates: [polyCoords],
          },
        },
        {
          type: "Feature",
          properties: { kind: "twilight" },
          geometry: {
            type: "LineString",
            coordinates: lineCoords,
          },
        },
        {
          type: "Feature",
          properties: { kind: "subsolar" },
          geometry: {
            type: "Point",
            coordinates: [Number(sunLon.toFixed(3)), Number(sunLat.toFixed(3))],
          },
        },
      ],
    };
  }

  global.SolarTerminator = {
    getSubsolarPoint,
    buildGeoJSON: buildTerminatorGeoJSON,
  };
})(window);
