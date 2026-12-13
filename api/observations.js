const endpoint = 'https://aviationweather.gov/api/data/metar';
const headers = { Accept: 'application/json', 'User-Agent': 'WeatherAtlas/1.0' };

async function reports(params) {
  const query = new URLSearchParams({ format: 'json', ...params });
  const response = await fetch(endpoint + '?' + query, { headers, signal: AbortSignal.timeout(10000) });
  if (response.status === 204) return [];
  if (!response.ok) throw new Error('Weather station service unavailable');
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('Invalid station report');
  return data;
}

function distance(lat, lon, station) {
  const rad = Math.PI / 180;
  const dlat = (station.lat - lat) * rad;
  const dlon = (station.lon - lon) * rad;
  const a = Math.sin(dlat / 2) ** 2 + Math.cos(lat * rad) * Math.cos(station.lat * rad) * Math.sin(dlon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
}

module.exports = async function observations(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Use GET for station observations.' });
  }
  const { lat, lon } = req.query;
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (typeof lat !== 'string' || !lat.trim() || typeof lon !== 'string' || !lon.trim() ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return res.status(400).json({ error: 'Supply valid lat and lon coordinates.' });
  }

  try {
    const latitudeSpan = 1.4;
    const longitudeSpan = Math.min(12, latitudeSpan / Math.max(0.1, Math.cos(latitude * Math.PI / 180)));
    const south = Math.max(-90, latitude - latitudeSpan);
    const north = Math.min(90, latitude + latitudeSpan);
    const west = longitude - longitudeSpan;
    const east = longitude + longitudeSpan;
    const boxes = west < -180
      ? [[south, west + 360, north, 180], [south, -180, north, east]]
      : east > 180
        ? [[south, west, north, 180], [south, -180, north, east - 360]]
        : [[south, west, north, east]];
    const nearby = (await Promise.all(boxes.map(box => reports({ bbox: box.map(value => value.toFixed(4)).join(',') })))).flat();
    const latest = nearby.filter(item => Number.isFinite(item.lat) && Number.isFinite(item.lon) && /^[A-Z0-9]{4}$/.test(item.icaoId))
      .map(item => ({ item, km: distance(latitude, longitude, item) }))
      .sort((a, b) => a.km - b.km || b.item.obsTime - a.item.obsTime)[0];
    if (!latest || latest.km > 150) return res.status(404).json({ error: 'No reporting station found within 150 km.' });

    let history = [];
    try { history = await reports({ ids: latest.item.icaoId, hours: '12' }); } catch { /* Keep the current observation available. */ }
    const unique = new Map([...history, latest.item].filter(item => Number.isFinite(item.obsTime)).map(item => [item.obsTime, item]));
    const observations = [...unique.values()].sort((a, b) => b.obsTime - a.obsTime);
    if (!observations.length) return res.status(404).json({ error: 'This station has no timestamped reports.' });
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=60');
    return res.status(200).json({ station: latest.item.icaoId, name: latest.item.name, distanceKm: Math.round(latest.km), observations });
  } catch {
    return res.status(502).json({ error: 'Station observations are temporarily unavailable.' });
  }
};
