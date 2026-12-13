/**
 * The Journal composer's server sync: which server text (if any) the box should adopt.
 * Seeds once loaded, then follows a newer note saved elsewhere (Today, Day, an agent) — but only
 * while the box is clean, so it never overwrites what the person is typing.
 */
export function adoptServerNote(server: string | null, body: string | null, saved: string | null): string | null {
  if (server === null) return null; // not loaded yet
  if (body === null) return server; // first load
  if (body === saved && server !== saved) return server; // clean box, newer note on the server
  return null;
}
