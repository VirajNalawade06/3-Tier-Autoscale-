const express = require('express');
const { Pool } = require('pg');
const app = express();
const PORT = process.env.PORT || 8080;

// --- Postgres connection (DB tier) ---
const pool = new Pool({
  host: process.env.PGHOST || 'postgres',
  port: process.env.PGPORT || 5432,
  user: process.env.PGUSER || 'appuser',
  password: process.env.PGPASSWORD || 'apppass',
  database: process.env.PGDATABASE || 'appdb',
  max: 10,
  idleTimeoutMillis: 30000,
});

// --- In-flight request tracking, used as the fast-reacting scaling signal ---
let inFlight = 0;
let windowRequests = 0;
let lastWindowStart = Date.now();
const WINDOW_MS = 1000;

app.use((req, res, next) => {
  inFlight++;
  windowRequests++;
  res.on('finish', () => { inFlight--; });
  next();
});

function currentRPS() {
  const now = Date.now();
  if (now - lastWindowStart >= WINDOW_MS) {
    const rps = windowRequests / ((now - lastWindowStart) / 1000);
    windowRequests = 0;
    lastWindowStart = now;
    return rps;
  }
  return windowRequests / Math.max((now - lastWindowStart) / 1000, 0.001);
}

// --- Health & readiness ---
app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));
app.get('/ready', (req, res) => res.status(200).json({ status: 'ready' }));

// --- Demo data endpoint (touches DB tier) ---
app.get('/api/data', async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW() as ts, $1::text as pod', [process.env.HOSTNAME || 'unknown']);
    res.json({ source: 'backend', pod: process.env.HOSTNAME, db_time: result.rows[0].ts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Synthetic load endpoint used by the load test to trigger scaling ---
app.get('/api/cpu-load', (req, res) => {
  const ms = parseInt(req.query.ms || '50', 10);
  const start = Date.now();
  while (Date.now() - start < ms) { Math.sqrt(Math.random()); } // busy-loop to burn CPU
  res.json({ pod: process.env.HOSTNAME, burned_ms: ms });
});

// --- Metrics endpoint polled directly by KEDA's metrics-api scaler ---
// No Prometheus required - KEDA polls this JSON endpoint on a short interval.
app.get('/api/metrics', (req, res) => {
  res.json({
    inFlightRequests: inFlight,
    requestsPerSecond: Math.round(currentRPS() * 100) / 100,
    pod: process.env.HOSTNAME,
  });
});

app.listen(PORT, () => console.log(`Backend listening on ${PORT}`));
