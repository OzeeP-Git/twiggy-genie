/** Prints a test token: npm run token -- '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}' */
import { getToken } from '../evals/client.ts';

console.log(
  await getToken(
    JSON.parse(process.argv[2] ?? '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'),
  ),
);
