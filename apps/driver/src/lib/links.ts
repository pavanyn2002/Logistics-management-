/**
 * The trip a tapped notification opens. The server links trip messages to `/driver/trips/<id>` (the web app's
 * driver pages); `/trips/<id>` is taken too. Anything else opens the home screen.
 */
export function tripIdFromUrl(url: string | null | undefined): string | null {
  const m = /^\/(?:driver\/)?trips\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i.exec(url ?? '');
  return m ? m[1].toLowerCase() : null;
}
