import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import * as alphaTab from '@coderline/alphatab';
import {zipSync} from 'fflate';
import {DEMO_SCORES} from '../data/demoScores.ts';
import {initialTrackIndexes} from './trackSelection.ts';

describe('initialTrackIndexes', () => {
  const tracks = [0, 1, 2, 3].map(index => ({index, isVisibleOnMultiTrack: index === 2}));

  it('reads the active GP track even when all tracks are visible, with explicit selections taking priority', () => {
    const all = tracks.map(t => ({...t, isVisibleOnMultiTrack: true}));
    const layout = new Uint8Array([0, 0, 0, 8, 1, 0, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 2]);
    const file = zipSync({'Content/LayoutConfiguration': layout});
    assert.deepEqual(initialTrackIndexes(all, [], file), [2]);
    assert.deepEqual(initialTrackIndexes(all, [1, 4], file), [0, 3]);
    layout[17] = 4;
    assert.deepEqual(initialTrackIndexes(all, [], zipSync({'Content/LayoutConfiguration': layout})), [0]);
    assert.deepEqual(initialTrackIndexes(all, [], file.slice(0, 20)), [0]);
  });

  it('uses the single visible track saved in a Guitar Pro file', () => {
    const settings = new alphaTab.Settings();
    const parser = new alphaTab.importer.AlphaTexImporter();
    parser.initFromString(DEMO_SCORES.find(demo => demo.id === 'ensemble')!.tex, settings);
    const score = parser.readScore();
    for (const track of score.tracks) track.isVisibleOnMultiTrack = track.index === 2;
    const bytes = new alphaTab.exporter.Gp7Exporter().export(score, settings);
    const imported = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
    assert.deepEqual(initialTrackIndexes(imported.tracks, [], bytes), [2]);
  });

  it('honors explicit one-based positions once each in score order', () => {
    assert.deepEqual(initialTrackIndexes(tracks, [1]), [0]);
    assert.deepEqual(initialTrackIndexes(tracks, [4, 2, 4, 9]), [1, 3]);
    assert.deepEqual(initialTrackIndexes(tracks, [1, 2, 3, 4]), [0, 1, 2, 3]);
  });

  it('falls back to file visibility or the first track for stale or missing positions', () => {
    assert.deepEqual(initialTrackIndexes(tracks, [9]), [2]);
    assert.deepEqual(initialTrackIndexes(tracks.map(t => ({...t, isVisibleOnMultiTrack: true})), []), [0]);
    assert.deepEqual(initialTrackIndexes(tracks.slice(0, 2), []), [0]);
    assert.deepEqual(initialTrackIndexes([], []), []);
  });
});
