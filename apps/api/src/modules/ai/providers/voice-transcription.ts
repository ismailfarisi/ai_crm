// WhatsApp and Telegram record native voice notes as Ogg Opus.
export const VOICE_MAX_BYTES = 3 * 1024 * 1024;
export const VOICE_MODEL = 'gpt-transcribe';
export const VOICE_USD_PER_MINUTE = 0.0045;

/** Opus granule positions count samples at 48 kHz regardless of input rate. */
export function voiceSeconds(bytes: Buffer): number {
  const invalid = () =>
    new Error('Expected a single Ogg Opus voice note up to 3 minutes.');
  if (bytes.length > VOICE_MAX_BYTES || bytes.length < 36) throw invalid();
  const stream = bytes.readUInt32LE(14);
  let offset = 0;
  let samples = 0;
  let preSkip = 0;
  while (offset < bytes.length) {
    if (
      offset + 27 > bytes.length ||
      bytes.toString('latin1', offset, offset + 4) !== 'OggS' ||
      bytes.readUInt32LE(offset + 14) !== stream
    )
      throw invalid();
    const segments = bytes[offset + 26];
    const start = offset + 27 + segments;
    if (start > bytes.length) throw invalid();
    if (!offset) {
      if (
        start + 19 > bytes.length ||
        bytes.toString('latin1', start, start + 8) !== 'OpusHead'
      )
        throw invalid();
      preSkip = bytes.readUInt16LE(start + 10);
    }
    let end = start;
    for (let i = offset + 27; i < start; i++) end += bytes[i];
    const granule = Number(bytes.readBigInt64LE(offset + 6));
    if (granule !== -1) {
      if (granule < samples) throw invalid();
      samples = granule;
    }
    if (
      end > bytes.length ||
      !!(bytes[offset + 5] & 4) !== (end === bytes.length)
    )
      throw invalid();
    offset = end;
  }
  const seconds = (samples - preSkip) / 48000;
  if (seconds <= 0 || seconds > 180) throw invalid();
  return Math.ceil(seconds);
}

export async function transcribeOpus(
  bytes: Buffer,
  key: string,
  seconds: number,
) {
  const form = new FormData();
  form.append('model', VOICE_MODEL);
  form.append(
    'file',
    new Blob([new Uint8Array(bytes)], { type: 'audio/ogg' }),
    'note.ogg',
  );
  const response = await fetch(
    'https://api.openai.com/v1/audio/transcriptions',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key },
      body: form,
      signal: AbortSignal.timeout(20000),
    },
  );
  if (!response.ok)
    throw new Error('Voice transcription failed (' + response.status + ')');
  const data = (await response.json()) as {
    text?: unknown;
    usage?: { seconds?: number };
  };
  const billed = data.usage?.seconds;
  return {
    text: typeof data.text === 'string' ? data.text.trim() : '',
    model: VOICE_MODEL,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      audioSeconds: typeof billed === 'number' && billed > 0 ? billed : seconds,
    },
  };
}
