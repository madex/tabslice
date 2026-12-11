declare module 'signalsmith-stretch' {
  export default function createStretch(
    context: AudioContext,
    options: AudioWorkletNodeOptions,
  ): Promise<AudioWorkletNode & {
    addBuffers(channels: Float32Array[], transfer: ArrayBuffer[]): Promise<number>;
    dropBuffers(): Promise<{start: number; end: number}>;
    start(when: number, offset: number, duration: undefined, rate: number): Promise<void>;
    stop(when: number): Promise<void>;
  }>;
}
