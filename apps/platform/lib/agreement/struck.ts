/**
 * Did the pasted page hold struck-through words? Its plain text has them as
 * ordinary words, so a rule that was crossed out would come back unnoticed:
 * the page then says so.
 *
 * The clipboard's HTML is read in a dead document: a DOMParser's runs no
 * script and loads nothing. It is asked this one question and dropped; no
 * part of it is ever shown or kept.
 */
export function hasStruckThrough(html: string): boolean {
  if (html === "") return false;
  const page = new DOMParser().parseFromString(html, "text/html");
  const hasWords = (element: Element) => (element.textContent ?? "").trim() !== "";
  const selectors = ["s", "strike", "del"];
  // Word and LibreOffice name some of their looks in a style sheet.
  for (const sheet of page.querySelectorAll("style"))
    for (const rule of (sheet.textContent ?? "").matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (/line-through/i.test(rule[2]!)) selectors.push(rule[1]!.replace(/<!--/g, "").trim());
  for (const selector of selectors) {
    try {
      if ([...page.body.querySelectorAll(selector)].some(hasWords)) return true;
    } catch {
      // Not a selector (an @-rule of Word's): nothing it could point at.
    }
  }
  return [...page.body.querySelectorAll("[style]")].some(
    (element) => /line-through/i.test(element.getAttribute("style")!) && hasWords(element),
  );
}
