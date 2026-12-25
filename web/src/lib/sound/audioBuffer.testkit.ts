export function audioBufferOf(samples: readonly number[], sampleRate = 1_000): AudioBuffer {
  const channel = Float32Array.from(samples);
  return { sampleRate, length: channel.length, duration: channel.length / sampleRate, numberOfChannels: 1, getChannelData: () => channel } as unknown as AudioBuffer;
}
