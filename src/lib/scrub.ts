// Strips anything that looks like an address from text before it is sent anywhere. Used on both client and server.
const RULES: [RegExp, string][] = [
  [/https?:\/\/\S+/gi, '[url]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]'],
  [/(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}(?:%\w+)?/gi, '[ip6]'],
  [/\b[\w-]+(?:\.[\w-]+)*\.(?:local|lan|internal|com|net|org|io|dev|app|co|me|info|xyz|cloud|arpa)\b/gi, '[host]'],
];

export function scrub(text: string): string {
  let out = text;
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}
