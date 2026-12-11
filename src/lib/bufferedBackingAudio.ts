import createStretch from 'signalsmith-stretch';

type StretchNode = Awaited<ReturnType<typeof createStretch>>;

// Keep long or unusually large files on the native streaming path.
const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_PCM_BYTES = 96 * 1024 * 1024;

export async function loadBufferedBackingAudio(
  context: AudioContext,
  url: string,
  embeddedBytes: Uint8Array | undefined,
  signal: AbortSignal,
) {
  let bytes: ArrayBuffer;
  if (embeddedBytes) {
    if (embeddedBytes.byteLength > MAX_COMPRESSED_BYTES) return null;
    bytes = new Uint8Array(embeddedBytes).buffer;
  } else {
    const response = await fetch(url, {signal});
    if (!response.ok || Number(response.headers.get('Content-Length')) > MAX_COMPRESSED_BYTES) return null;
    bytes = await response.arrayBuffer();
  }

  if (bytes.byteLength > MAX_COMPRESSED_BYTES || signal.aborted) return null;
  const buffer = await context.decodeAudioData(bytes);
  const {duration, length, numberOfChannels} = buffer;
  if (length * numberOfChannels * Float32Array.BYTES_PER_ELEMENT > MAX_PCM_BYTES || signal.aborted) return null;

  const stretch: StretchNode = await createStretch(context, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [numberOfChannels],
  });
  if (signal.aborted) {
    stretch.port.close();
    return null;
  }
  const channels = Array.from({length: numberOfChannels}, (_, index) => {
    const channel = new Float32Array(length);
    buffer.copyFromChannel(channel, index);
    return channel;
  });
  // Transfer ownership to the audio thread so the mixer holds just one PCM copy.
  await stretch.addBuffers(channels, channels.map(channel => channel.buffer));
  if (signal.aborted) {
    void stretch.dropBuffers().finally(() => stretch.port.close());
    return null;
  }

  const gain = context.createGain();
  gain.gain.value = 0;
  stretch.connect(gain).connect(context.destination);
  return new BufferedBackingAudio(context, stretch, gain, duration);
}

export class BufferedBackingAudio {
  private rate: number | null = null;
  private offset = 0;
  private volume = 0;

  constructor(
    private readonly context: AudioContext,
    private readonly stretch: StretchNode,
    private readonly gain: GainNode,
    readonly duration: number,
  ) {}

  setVolume(volume: number) {
    this.volume = volume;
    if (this.rate !== null) this.gain.gain.setTargetAtTime(volume, this.context.currentTime, 0.005);
  }

  sync(position: number, rate: number, offset: number, isSeek: boolean) {
    if (!isSeek && this.rate !== null && Math.abs(rate - this.rate) < 0.001 && offset === this.offset) return;
    const now = this.context.currentTime;
    if (this.rate === null) this.gain.gain.setTargetAtTime(this.volume, now, 0.005);
    this.rate = rate;
    this.offset = offset;
    void this.stretch.start(now, position + offset, undefined, rate);
  }

  pause() {
    if (this.rate === null) return;
    this.rate = null;
    const now = this.context.currentTime;
    this.gain.gain.setTargetAtTime(0, now, 0.005);
    void this.stretch.stop(now);
  }

  dispose() {
    void this.stretch.dropBuffers().finally(() => this.stretch.port.close());
    this.stretch.disconnect();
    this.gain.disconnect();
  }
}
