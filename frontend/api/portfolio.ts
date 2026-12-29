import { ownerRoute } from './_access.js';
import handler from './_owner_portfolio.js';

import { watchOwner } from './_watch_store.js';
import { weatherResults } from './_weather_results.js';

export default ownerRoute((req, res) => {
  if (req.query?.results !== undefined) return weatherResults(req, res);
  return req.query?.watch ? watchOwner(req, res) : handler(req, res);
});
