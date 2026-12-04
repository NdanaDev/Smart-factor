import { createServer } from 'node:http';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 4001);

// VSDC_DEMO_ENDPOINTS=false turns off POST /vsdc/demo/credit-notes.
const demo = process.env.VSDC_DEMO_ENDPOINTS !== 'false';

createServer(createApp({ demo })).listen(port, () => {
  console.log(`Mock ZRA VSDC (SIMULATION) listening on http://localhost:${port}`);
});
