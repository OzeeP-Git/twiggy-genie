/** Things that must never be readable in a log, wherever they turn up. */
const secrets: [RegExp, string][] = [
  [/\bsk-[\w*-]{8,}/g, 'sk-***'],
  [/\btwg_[a-z]+_[\w-]+/g, 'twg_***'],
  [/\bBearer\s+\S+/gi, 'Bearer ***'],
  [/(:\/\/[^\s:/@]+:)[^\s@]+@/g, '$1***@'],
  [/[\w.+-]+@[\w-]+\.[\w.]+/g, '***@***'],
];
export const withoutSecrets = (text: string) => secrets.reduce((t, [pattern, mask]) => t.replace(pattern, mask), text);

/**
 * Logs what went wrong and where in the code. Not the error object itself: libraries attach requests, answers and
 * database rows to theirs, and those are people's words and addresses.
 */
export function logError(what: string, error: unknown) {
  const {
    message = String(error),
    code,
    stack = '',
  } = (error ?? {}) as { message?: string; code?: string; stack?: string };
  const places = stack.split('\n').filter((line) => /^\s+at /.test(line));
  const said = withoutSecrets(message).slice(0, 400);
  console.error([`${what}: ${said}${code ? ` [${code}]` : ''}`, ...places.slice(0, 5)].join('\n'));
}
