/**
 * static/js/gazetteer.js
 * Lightweight offline gazetteer (major cities, physical regions, and oceans)
 * so place readouts never fall back to raw coordinates as a headline.
 */

(function (global) {
  "use strict";

  const CITIES = [
    ["Phoenix", 33.45, -112.07],
    ["Los Angeles", 34.05, -118.24],
    ["San Francisco", 37.77, -122.42],
    ["Denver", 39.74, -104.99],
    ["Seattle", 47.61, -122.33],
    ["Chicago", 41.88, -87.63],
    ["New York", 40.71, -74.01],
    ["Miami", 25.76, -80.19],
    ["Austin", 30.27, -97.74],
    ["Honolulu", 21.31, -157.86],
    ["Anchorage", 61.22, -149.90],
    ["Toronto", 43.65, -79.38],
    ["Vancouver", 49.28, -123.12],
    ["Mexico City", 19.43, -99.13],
    ["Havana", 23.11, -82.37],
    ["Bogota", 4.71, -74.07],
    ["Quito", -0.18, -78.47],
    ["Lima", -12.05, -77.04],
    ["Santiago", -33.45, -70.67],
    ["Buenos Aires", -34.60, -58.38],
    ["Sao Paulo", -23.55, -46.63],
    ["Rio de Janeiro", -22.91, -43.17],
    ["Reykjavik", 64.15, -21.94],
    ["London", 51.51, -0.13],
    ["Dublin", 53.35, -6.26],
    ["Paris", 48.86, 2.35],
    ["Madrid", 40.42, -3.70],
    ["Lisbon", 38.72, -9.14],
    ["Berlin", 52.52, 13.40],
    ["Rome", 41.90, 12.50],
    ["Athens", 37.98, 23.73],
    ["Oslo", 59.91, 10.75],
    ["Stockholm", 59.33, 18.07],
    ["Warsaw", 52.23, 21.01],
    ["Kyiv", 50.45, 30.52],
    ["Istanbul", 41.01, 28.98],
    ["Cairo", 30.04, 31.24],
    ["Casablanca", 33.57, -7.59],
    ["Algiers", 36.75, 3.06],
    ["Tunis", 36.81, 10.18],
    ["Lagos", 6.52, 3.38],
    ["Accra", 5.60, -0.19],
    ["Nairobi", -1.29, 36.82],
    ["Addis Ababa", 9.03, 38.74],
    ["Kinshasa", -4.44, 15.27],
    ["Johannesburg", -26.20, 28.05],
    ["Cape Town", -33.92, 18.42],
    ["Windhoek", -22.56, 17.07],
    ["Riyadh", 24.71, 46.68],
    ["Dubai", 25.20, 55.27],
    ["Tehran", 35.69, 51.39],
    ["Tashkent", 41.30, 69.24],
    ["Mumbai", 19.08, 72.88],
    ["New Delhi", 28.61, 77.21],
    ["Bengaluru", 12.97, 77.59],
    ["Dhaka", 23.81, 90.41],
    ["Bangkok", 13.76, 100.50],
    ["Singapore", 1.35, 103.82],
    ["Jakarta", -6.21, 106.85],
    ["Ho Chi Minh City", 10.82, 106.63],
    ["Manila", 14.60, 120.98],
    ["Beijing", 39.90, 116.41],
    ["Shanghai", 31.23, 121.47],
    ["Hong Kong", 22.32, 114.17],
    ["Taipei", 25.03, 121.57],
    ["Seoul", 37.57, 126.98],
    ["Tokyo", 35.68, 139.65],
    ["Alice Springs", -23.70, 133.88],
    ["Perth", -31.95, 115.86],
    ["Sydney", -33.87, 151.21],
    ["Melbourne", -37.81, 144.96],
    ["Auckland", -36.85, 174.76],
  ];

  const REGIONS = [
    ["Sahara", 15, 32, -16, 35],
    ["Arabian Peninsula", 13, 32, 35, 60],
    ["Mediterranean Basin", 31, 44, -6, 35],
    ["Western Europe", 43, 59, -10, 18],
    ["Eastern Europe", 44, 60, 18, 45],
    ["Scandinavia", 55, 71, 4, 32],
    ["Siberia", 52, 74, 60, 145],
    ["Central Asia", 36, 52, 50, 86],
    ["Tibetan Plateau", 28, 39, 78, 102],
    ["South Asia", 7, 34, 66, 93],
    ["East Asia", 22, 48, 102, 142],
    ["Southeast Asia", -10, 22, 93, 135],
    ["Australian Outback", -34, -12, 113, 152],
    ["Southern Africa", -35, -12, 12, 40],
    ["Equatorial Africa", -12, 14, 8, 44],
    ["North America", 24, 58, -128, -64],
    ["Arctic North America", 58, 78, -168, -55],
    ["Central America", 8, 24, -106, -77],
    ["Amazon Basin", -16, 6, -76, -46],
    ["Andes & Southern Cone", -55, -16, -76, -52],
    ["Greenland", 60, 83, -58, -18],
    ["Antarctica", -85, -64, -180, 180],
    ["Arctic Ocean", 72, 85, -180, 180],
    ["North Atlantic", 5, 66, -75, -8],
    ["South Atlantic", -58, 5, -62, 18],
    ["Indian Ocean", -58, 22, 22, 114],
    ["North Pacific", 4, 62, 122, -110],
    ["South Pacific", -58, 4, 142, -72],
  ];

  function formatCoords(lat, lon) {
    const ns = lat >= 0 ? "N" : "S";
    const ew = lon >= 0 ? "E" : "W";
    return `${Math.abs(lat).toFixed(1)}°${ns} ${Math.abs(lon).toFixed(1)}°${ew}`;
  }

  function inLonRange(lon, minLon, maxLon) {
    if (minLon <= maxLon) return lon >= minLon && lon <= maxLon;
    return lon >= minLon || lon <= maxLon; // crosses antimeridian
  }

  function resolvePlaceLabel(lat, lon) {
    let bestName = null;
    let bestD2 = 3.2 * 3.2;
    for (let i = 0; i < CITIES.length; i++) {
      const [name, pLat, pLon] = CITIES[i];
      const dLat = lat - pLat;
      let dLon = lon - pLon;
      if (dLon > 180) dLon -= 360;
      if (dLon < -180) dLon += 360;
      const d2 = dLat * dLat + dLon * dLon;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestName = name;
      }
    }
    if (bestName) return bestName;

    for (let i = 0; i < REGIONS.length; i++) {
      const [rName, latMin, latMax, lonMin, lonMax] = REGIONS[i];
      if (lat >= latMin && lat <= latMax && inLonRange(lon, lonMin, lonMax)) {
        return rName;
      }
    }
    return "Open ocean";
  }

  global.EcoGazetteer = {
    resolvePlaceLabel,
    formatCoords,
  };
})(window);
