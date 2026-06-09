'use strict';

const BLIND_SCHEDULE = [
  { level: 1, smallBlind: 50,   bigBlind: 100,  ante: 0   },
  { level: 2, smallBlind: 100,  bigBlind: 200,  ante: 25  },
  { level: 3, smallBlind: 200,  bigBlind: 400,  ante: 50  },
  { level: 4, smallBlind: 400,  bigBlind: 800,  ante: 100 },
  { level: 5, smallBlind: 600,  bigBlind: 1200, ante: 150 },
  { level: 6, smallBlind: 1000, bigBlind: 2000, ante: 200 },
];

const HANDS_PER_LEVEL = 10;

class BlindManager {
  constructor() {
    this.handsPlayed = 0;
    this.currentLevelIndex = 0;
  }

  /**
   * Call at the start of each hand.
   */
  onHandStarted() {
    this.handsPlayed++;
  }

  /**
   * Returns the current blind level info.
   */
  getCurrentLevel() {
    return BLIND_SCHEDULE[this.currentLevelIndex];
  }

  /**
   * Advance blind level if threshold reached.
   * Returns true if level changed.
   */
  advanceIfNeeded() {
    const newLevelIndex = Math.min(
      Math.floor(this.handsPlayed / HANDS_PER_LEVEL),
      BLIND_SCHEDULE.length - 1,
    );
    if (newLevelIndex !== this.currentLevelIndex) {
      this.currentLevelIndex = newLevelIndex;
      return true;
    }
    return false;
  }

  /**
   * How many hands have been played at the current level?
   */
  handsThisLevel() {
    return this.handsPlayed % HANDS_PER_LEVEL;
  }

  /**
   * How many hands until the next level?
   */
  handsUntilNextLevel() {
    if (this.currentLevelIndex >= BLIND_SCHEDULE.length - 1) {
      return null; // already at max level
    }
    return HANDS_PER_LEVEL - this.handsThisLevel();
  }

  getSchedule() {
    return BLIND_SCHEDULE;
  }
}

module.exports = { BlindManager, BLIND_SCHEDULE, HANDS_PER_LEVEL };
