'use strict';

const express = require('express');
const stepController = require('../debug/stepController');

const router = express.Router();

// POST /debug/resume — advance one step
router.post('/resume', (_req, res) => {
  stepController.resume();
  res.json({ ok: true });
});

// POST /debug/fast — enable fast-track (bypass all step waits and delays)
router.post('/fast', (_req, res) => {
  stepController.enableFastTrack();
  res.json({ ok: true, fast_track: true });
});

// POST /debug/slow — disable fast-track, return to step/slow mode
router.post('/slow', (_req, res) => {
  stepController.disableFastTrack();
  res.json({ ok: true, fast_track: false });
});

// GET /debug/status
router.get('/status', (_req, res) => {
  res.json({
    step_mode: stepController.isStepMode(),
    waiting: stepController.isWaiting(),
    fast_track: stepController.isFastTrack(),
  });
});

module.exports = router;
