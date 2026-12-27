import { ownerRoute } from './_access.js';
import handler from './_owner_portfolio.js';

import { watchOwner } from './_watch_store.js';

export default ownerRoute((req, res) => req.query?.watch ? watchOwner(req, res) : handler(req, res));
