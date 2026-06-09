'use strict';

let _resolve = null;
let _waiting = false;
let _fastTrack = false; // when true, bypass all step waits and delays

function isStepMode() {
  return process.env.STEP_MODE === 'true';
}

async function waitForResume() {
  if (!isStepMode() || _fastTrack) return;
  _waiting = true;
  await new Promise((resolve) => { _resolve = resolve; });
  _waiting = false;
}

function resume() {
  if (_resolve) {
    _resolve();
    _resolve = null;
  }
}

function enableFastTrack() {
  _fastTrack = true;
  // Release any currently waiting step so the game isn't stuck
  resume();
}

function disableFastTrack() {
  _fastTrack = false;
}

function isFastTrack() { return _fastTrack; }
function isWaiting() { return _waiting && !_fastTrack; }

module.exports = { waitForResume, resume, enableFastTrack, disableFastTrack, isFastTrack, isWaiting, isStepMode };
