import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const meteorRequire = createRequire(resolve('programs/server/npm/node_modules/meteor/ddp-server/package.json'));
const sockjs = meteorRequire('sockjs');
const createServer = sockjs.createServer;

// Dopame's native HTTP connector can close an idle polling request before
// Meteor's default 45-second SockJS heartbeat.
sockjs.createServer = options => createServer({ ...options, heartbeat_delay: 3500 });
