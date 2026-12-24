const LIMIT = 110;

/** One line of a passage: spaces tidied, and a long one cut at a word with "…". */
export function shortQuote(passage: string): string {
  const words = passage.replace(/\s+/g, " ").trim();
  if (words.length <= LIMIT) return words;
  const space = words.lastIndexOf(" ", LIMIT);
  return `${words.slice(0, space > 0 ? space : LIMIT)}…`;
}
