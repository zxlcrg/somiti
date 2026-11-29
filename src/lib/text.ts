/**
 * Free text as it will be stored: Unicode NFC (Bangla typed with different
 * keyboards becomes the same letters) and single spaces, so the same name
 * always compares, searches and matches the same. Safe in the browser too,
 * so a form can tell what the server will treat as a change.
 */
export function cleanText(v: string): string {
  return v.normalize("NFC").replace(/\s+/g, " ").trim();
}
