/** Returns the executor's compact command only for a leading Markdown paragraph, never code. */
export function resolveNativeCompactPrompt(prompt: string, advertisedCommands?: readonly string[]): string | undefined {
  if (!advertisedCommands?.some((command) => command === '/compact' || command === 'compact')) return undefined;
  const text = prompt.trimEnd();
  const prefix = /^(?:[ \t]*[\r\n])* {0,3}(?=\/compact(?: |$))/u.exec(text)?.[0];
  return prefix === undefined ? undefined : text.slice(prefix.length);
}
