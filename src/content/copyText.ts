/**
 * Copy text from the content script. `navigator.clipboard` is missing on plain
 * http pages and rejected where the site's Permissions-Policy forbids it, so
 * fall back to the copy command. Must be called from a user gesture.
 */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    if (!copyWithCommand(text)) throw new Error('Clipboard is unavailable on this page');
  }
}

function copyWithCommand(text: string): boolean {
  let handled = false;
  // Runs first on window, so the page's own copy handlers can't alter the text.
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData.setData('text/plain', text);
    handled = true;
  };
  window.addEventListener('copy', onCopy, true);
  try {
    return document.execCommand('copy') && handled;
  } finally {
    window.removeEventListener('copy', onCopy, true);
  }
}
