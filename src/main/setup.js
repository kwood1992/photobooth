'use strict';

// The first-run setup window owns the hand-off into kiosk mode. On macOS the
// kiosk window enters a new fullscreen Space asynchronously; closing the
// always-on-top admin window afterwards can leave that Space blank. Tear the
// admin window down first, then start the kiosk.
function completeSetup({ configured, startKiosk, closeAdmin }) {
  if (!configured) return false;
  closeAdmin();
  startKiosk();
  return true;
}

module.exports = { completeSetup };
