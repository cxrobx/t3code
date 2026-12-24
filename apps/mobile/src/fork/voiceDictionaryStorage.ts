import type { VoiceTranscriber } from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";
import * as Atom from "effect/reactivity/Atom";
import { File, Paths } from "expo-file-system";

import { appAtomRegistry } from "../state/atom-registry";
import {
  VOICEINK_DEFAULT_DICTIONARY,
  applyForkVoiceDictionaryToText,
  sanitizeForkVoiceDictionary,
  toSpeechCustomWords,
  type ForkVoiceDictionary,
} from "./voiceDictionaryModel";

const DICTIONARY_FILENAME = "cx-voice-dictionary.json";

function dictionaryFile(): File | null {
  try {
    return new File(Paths.document, DICTIONARY_FILENAME);
  } catch {
    return null;
  }
}

function readDictionaryFile(): ForkVoiceDictionary {
  const file = dictionaryFile();
  if (!file) return VOICEINK_DEFAULT_DICTIONARY;
  try {
    if (!file.exists) return VOICEINK_DEFAULT_DICTIONARY;
    const parsed = sanitizeForkVoiceDictionary(JSON.parse(file.textSync()));
    if (parsed !== null) return parsed;
  } catch {
    // Missing or unreadable file falls back to the VoiceInk seed.
  }
  return VOICEINK_DEFAULT_DICTIONARY;
}

function writeDictionaryFile(dictionary: ForkVoiceDictionary): void {
  const file = dictionaryFile();
  if (!file) return;
  try {
    file.writeSync(JSON.stringify(dictionary));
  } catch {
    // Non-fatal: keep the in-memory atom updated even if the sandbox blocks writes.
  }
}

const storedDictionaryAtom = Atom.make<ForkVoiceDictionary | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:fork-voice-dictionary:stored"),
);

export const forkVoiceDictionaryAtom = Atom.make((get) => {
  const stored = get(storedDictionaryAtom);
  if (stored !== null) return stored;
  return readDictionaryFile();
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:fork-voice-dictionary"));

export function readForkVoiceDictionary(): ForkVoiceDictionary {
  return appAtomRegistry.get(forkVoiceDictionaryAtom);
}

export function saveForkVoiceDictionary(next: ForkVoiceDictionary): void {
  appAtomRegistry.set(storedDictionaryAtom, next);
  writeDictionaryFile(next);
}

export function resetForkVoiceDictionaryToVoiceInk(): void {
  saveForkVoiceDictionary(VOICEINK_DEFAULT_DICTIONARY);
}

export function forkSpeechTranscriptionOptions(): SpeechTranscriptionOptions {
  return {
    ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    speechCustomWords: toSpeechCustomWords(readForkVoiceDictionary()),
  };
}

/**
 * Wraps any mobile voice transcriber (on-device Apple Speech, environment local model, or cloud)
 * so every finished transcript passes through the CX Code dictionary without UI flicker.
 */
export function withForkVoiceDictionary(
  transcriber: VoiceTranscriber | null,
): VoiceTranscriber | null {
  if (!transcriber) return null;
  const apply = (text: string) => applyForkVoiceDictionaryToText(text, readForkVoiceDictionary());
  return {
    async prepare(options) {
      const prepared = await transcriber.prepare(options);
      return {
        get locale() {
          return prepared.locale;
        },
        ...(prepared.start
          ? {
              start: async (uri, startOptions) => {
                const text = await prepared.start!(uri, startOptions);
                return text === null ? null : apply(text);
              },
            }
          : {}),
        transcribe: async (uri, transcribeOptions) =>
          apply(await prepared.transcribe(uri, transcribeOptions)),
        ...(prepared.streaming
          ? {
              streaming: {
                finish: async (finishOptions) =>
                  apply(await prepared.streaming!.finish(finishOptions)),
              },
            }
          : {}),
      };
    },
  };
}
