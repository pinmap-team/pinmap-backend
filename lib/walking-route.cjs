const ENDPOINT = 'https://apis.openapi.sk.com/tmap/routes/pedestrian?version=1';

function validPoint(point) {
  return Array.isArray(point) && point.length === 2 &&
    Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
    point[0] >= 33 && point[0] <= 39.5 && point[1] >= 124 && point[1] <= 132;
}

function parseRoute(data) {
  if (!Array.isArray(data?.features)) throw new Error('invalid_route');
  const path = [];
  for (const feature of data.features) {
    const geometry = feature?.geometry;
    const lines = geometry?.type === 'LineString' ? [geometry.coordinates] :
      geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
    for (const line of lines) for (const [lng, lat] of line) {
      const point = [lat, lng];
      if (!validPoint(point)) throw new Error('invalid_route');
      if (!path.length || path.at(-1)[0] !== lat || path.at(-1)[1] !== lng) path.push(point);
    }
  }
  const meters = Number(data.features.find(feature => Number.isFinite(Number(feature?.properties?.totalDistance)))?.properties.totalDistance);
  if (path.length < 2 || !Number.isFinite(meters) || meters <= 0) throw new Error('invalid_route');
  return { path, meters };
}

async function walkingRoute(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  const origin = req.headers?.origin;
  if (origin && !['https://pinmap-prototype.vercel.app', 'http://127.0.0.1:8093', 'http://localhost:8093'].includes(origin)) {
    return res.status(403).json({ error: 'origin_not_allowed' });
  }
  const { start, end } = req.body || {};
  if (!validPoint(start) || !validPoint(end)) return res.status(400).json({ error: 'invalid_points' });
  const key = process.env.TMAP_APP_KEY?.trim();
  if (!key) return res.status(503).json({ error: 'route_not_configured' });
  try {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', appKey: key },
      body: JSON.stringify({ startX: start[1], startY: start[0], endX: end[1], endY: end[0],
        startName: encodeURIComponent('출발'), endName: encodeURIComponent('도착'),
        reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO', searchOption: '10' }),
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) return res.status(502).json({ error: 'route_provider_error', providerStatus: response.status });
    return res.status(200).json(parseRoute(await response.json()));
  } catch {
    return res.status(502).json({ error: 'route_unavailable' });
  }
}

module.exports = walkingRoute;
module.exports.parseRoute = parseRoute;
