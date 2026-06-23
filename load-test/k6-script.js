import http from 'k6/http';
import { sleep } from 'k6';

// Ramps from a steady baseline up to ~3x load almost immediately, holds it,
// then ramps down. Watch `kubectl get hpa -n three-tier-demo -w` and
// `kubectl get pods -n three-tier-demo -w` in two other terminals while this runs.
export const options = {
  scenarios: {
    burst_300pct: {
      executor: 'ramping-vus',
      startVUs: 10,
      stages: [
        { duration: '30s', target: 10 },   // baseline load
        { duration: '3s',  target: 40 },   // sudden 300% jump - the test
        { duration: '60s', target: 40 },   // hold so you can observe scale-up
        { duration: '30s', target: 10 },   // back to baseline - observe scale-down
      ],
    },
  },
};

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';

export default function () {
  http.get(`${BASE_URL}/api/cpu-load?ms=100`);
  sleep(0.2);
}
