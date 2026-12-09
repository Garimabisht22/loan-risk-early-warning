import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';

const clientPath = fileURLToPath(new URL('../dist/loan-risk/browser', import.meta.url));
const port = Number(process.env.PORT || 3000);
// Bind the demo to localhost, where Express serves both the API and the compiled Angular client.
createApp({ clientPath }).listen(port, '127.0.0.1', () => {
  console.log('Loan risk workspace listening at http://127.0.0.1:' + port);
});
