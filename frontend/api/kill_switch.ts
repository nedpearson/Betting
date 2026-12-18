import { ownerRoute } from './_access.js';
import handler from './_owner_kill_switch.js';

export default ownerRoute(handler);
