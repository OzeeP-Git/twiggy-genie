import { useEffect, useRef, useState } from 'react';

type Recognition = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null };
const Speech: (new () => Recognition) | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export const canListen = Boolean(Speech);
export const canSpeak = 'speechSynthesis' in window;

/** Speech in. Shows words as they are heard and hands over the final sentence. */
export function useMicrophone(lang: string, onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const deliver = useRef(onFinal);
  deliver.current = onFinal;
  useEffect(() => () => recognition.current?.stop(), []);

  const start = () => {
    if (!Speech) return;
    window.speechSynthesis?.cancel();
    const r = new Speech();
    recognition.current = r;
    r.lang = lang; r.interimResults = true; r.continuous = false;
    let final = '';
    r.onresult = (e) => {
      const results = [...e.results] as { isFinal: boolean; 0: { transcript: string } }[];
      setHeard(results.map((x) => x[0].transcript).join(' '));
      final = results.filter((x) => x.isFinal).map((x) => x[0].transcript).join(' ').trim();
    };
    r.onerror = (e) => setProblem(e.error === 'not-allowed' ? 'Allow the microphone in your browser to talk to Genie.' : e.error === 'no-speech' ? 'I did not hear anything. Tap the mic and try again.' : 'Voice is not available right now. You can type instead.');
    r.onend = () => { setListening(false); setHeard(''); if (final) deliver.current(final); };
    setProblem(null); setListening(true);
    r.start();
  };
  return { listening, heard, problem, start, stop: () => recognition.current?.stop() };
}

/** Speech out. */
export function speak(text: string, lang: string) {
  if (!canSpeak) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text.replace(/₹\s?([\d,]+)/g, '$1 rupees').replace(/TWG-\w+/g, 'your order').replace(/×/g, ''));
  utterance.lang = lang;
  const voice = window.speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === lang) ?? null;
  if (voice) utterance.voice = voice;
  window.speechSynthesis.speak(utterance);
}
