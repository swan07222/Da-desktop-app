// @ts-check
'use strict';

// Names and small rules several parts of the main process share (studio, review, work, transfers), kept in one place

/** A shot's package name (packcheck.py NAME_RE): p1_t001-1 */
const NAME_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*-\d+$/;
/** The ZIP Studio expects for a shot: <shot>.zip, or <shot>-repair.zip for a fix */
const SHOT_ZIP_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*-\d+(?:-repair)?\.zip$/;
/** A transfer still going */
const ACTIVE = new Set(['queued', 'running', 'retry']);
const isActive = (state) => ACTIVE.has(state);
/** Progress in whole percent, never 100 before the end */
const pct = (received, total) => (total ? Math.min(99, Math.floor((received / total) * 100)) : 0);
/** The shot a ZIP's file name points at: "p1_t001-1-repair (2).zip" → p1_t001-1 */
const zipStem = (file) => String(file).replace(/^.*[\\/]/, '').replace(/\.zip$/i, '').replace(/ \(\d+\)$/, '').replace(/-repair$/i, '');

module.exports = { NAME_RE, SHOT_ZIP_RE, ACTIVE, isActive, pct, zipStem };
