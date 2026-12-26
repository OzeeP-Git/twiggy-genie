import { useEffect, useRef, useState } from 'react';

interface Recognition {
  lang: string;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}
const globals = window as unknown as Record<string, (new () => Recognition) | undefined>;
const Speech = globals.SpeechRecognition ?? globals.webkitSpeechRecognition;
export const canListen = Speech !== undefined;
export const canSpeak = 'speechSynthesis' in window;
export const LANGUAGES = [
  ['en-IN', 'English and Hinglish'],
  ['hi-IN', 'हिन्दी'],
] as const;

const problems: Record<string, string> = {
  'not-allowed': 'Allow the microphone in your browser to talk to Genie.',
  'no-speech': 'I did not hear anything. Tap the mic and try again.',
};

/** Speech in. Shows words as they are heard and hands over the finished sentence, or tells that nobody spoke. */
export function useMicrophone(lang: string, on: { heard: (text: string) => void; silence: () => void }) {
  const [listening, setListening] = useState(false);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const handlers = useRef(on);
  useEffect(() => {
    handlers.current = on;
  });
  useEffect(() => () => recognition.current?.stop(), []);

  const start = () => {
    if (!Speech) return;
    window.speechSynthesis?.cancel();
    const r = new Speech();
    recognition.current = r;
    r.lang = lang;
    r.interimResults = true;
    let sentence = '';
    r.onresult = ({ results }) => {
      const parts = Array.from(results);
      const text = (list: typeof parts) => list.map((p) => p[0].transcript).join(' ');
      setDraft(text(parts));
      sentence = text(parts.filter((p) => p.isFinal)).trim();
    };
    r.onerror = ({ error }) => setProblem(problems[error] ?? 'Voice is not available right now. You can type instead.');
    r.onend = () => {
      setListening(false);
      setDraft('');
      if (sentence) handlers.current.heard(sentence);
      else handlers.current.silence();
    };
    setProblem(null);
    setListening(true);
    r.start();
  };
  return { listening, draft, problem, setProblem, start, stop: () => recognition.current?.stop() };
}

/** Written text the way it should sound. */
const spoken = (text: string) =>
  text
    .replace(/₹\s?(\d+(?:,\d+)*)/g, '$1 rupees')
    .replace(/TWG-\w+/g, 'your order')
    .replace(/ × /g, ' ');

/** Reads a reply aloud while it is still being written, one sentence at a time, and says when it is done. */
export class Speaker {
  private rest = '';
  private queued = 0;
  private ended = false;
  private readonly lang: string;
  private readonly onDone: () => void;
  constructor(lang: string, onDone: () => void) {
    this.lang = lang;
    this.onDone = onDone;
    window.speechSynthesis.cancel();
  }
  add(text: string) {
    this.rest += text;
    for (let cut = /[.!?।]\s/.exec(this.rest); cut; cut = /[.!?।]\s/.exec(this.rest)) {
      this.say(this.rest.slice(0, cut.index + 1));
      this.rest = this.rest.slice(cut.index + 2);
    }
  }
  end() {
    this.say(this.rest);
    this.ended = true;
    if (!this.queued) this.onDone();
  }
  private say(sentence: string) {
    if (!sentence.trim()) return;
    const utterance = new SpeechSynthesisUtterance(spoken(sentence));
    utterance.lang = this.lang;
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === this.lang);
    if (voice) utterance.voice = voice;
    this.queued++;
    utterance.onend = utterance.onerror = () => {
      this.queued--;
      if (this.ended && !this.queued) this.onDone();
    };
    window.speechSynthesis.speak(utterance);
  }
}
