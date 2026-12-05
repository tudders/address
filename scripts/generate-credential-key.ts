// Prints a key for `INTEGRATION_CREDENTIAL_KEY`, which encrypts tenant integration credentials at
// rest. Add it to `.dev.vars` locally and set it with `wrangler secret put` per environment.
//
// Rotating this key makes existing stored credentials unreadable until each connection is
// reconnected: connection rows carry the key version they were written with.

const key = crypto.getRandomValues(new Uint8Array(32));
let binary = '';
for (const byte of key) binary += String.fromCharCode(byte);

console.log(btoa(binary));
