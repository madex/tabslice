import {unzipSync} from 'fflate';

interface ScoreTrack {
  index: number;
  isVisibleOnMultiTrack: boolean;
}

// alphaTab imports the visibility flags but skips the trailing selected track
// in GP's LayoutConfiguration. Standard GP7/8 layouts have a six-byte header,
// one visibility byte per track in the full score and one per individual part.
function savedTrackIndex(file: Uint8Array, count: number): number | undefined {
  if (file[0] !== 0x50 || file[1] !== 0x4b || count < 2) return;
  const name = 'Content/LayoutConfiguration';
  const offset = 6 + 2 * count;
  try {
    const layout = unzipSync(file, {
      filter: entry => entry.name === name && entry.originalSize === offset + 4,
    })[name];
    if (!layout || layout.length !== offset + 4) return;
    const index = new DataView(layout.buffer, layout.byteOffset, layout.byteLength).getUint32(offset);
    if (index < count) return index;
  } catch {
    // Optional view metadata must never prevent an otherwise valid score loading.
  }
}

/** URL positions are one-based; alphaTab expects zero-based indexes in score order. */
export function initialTrackIndexes(tracks: ScoreTrack[], positions: number[], file?: Uint8Array): number[] {
  const requested = new Set(positions);
  const selected = tracks.filter(t => requested.has(t.index + 1));
  if (selected.length) return selected.map(t => t.index);

  const active = file && savedTrackIndex(file, tracks.length);
  if (active !== undefined) return [active];

  const visible = tracks.filter(t => t.isVisibleOnMultiTrack);
  if (visible.length === 1) return [visible[0].index];
  return tracks.length ? [tracks[0].index] : [];
}
