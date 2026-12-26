// Settings › Agreement in a browser: pastes (what stays, what drops, the
// struck-through warning), tags that stay letters, two languages, a
// colleague's save in between, letters that can't be printed, an answer that
// never comes, and who opens the page. Every text here is invented.
//
// The tests follow one another on the one shop.
import { test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { inventedText, inventedThai } from "../lib/agreement/invented-text";
import { careShop, expect, fitsThePhone } from "./care-shop";

test.describe.configure({ mode: "serial" });
const { SHOP, open, close, role } = careShop("agreement");

let page: Page;
const address = `/${SHOP.slug}/settings/agreement`;
const terms = () => page.getByLabel("Your terms");
const look = () => page.getByRole("region", { name: "Finished look" }).first();
const save = () => page.getByRole("button", { name: "Save", exact: true }).click();
const struck = () =>
  page.getByRole("alert").filter({
    hasText:
      "The pasted text had struck-through passages. Please check them: they are in the text now.",
  });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  page = await open(browser, baseURL);
});
test.afterAll(close);

/** A paste into the terms as a browser makes it: the page's HTML and its plain text. */
async function paste(html: string, text: string) {
  await expect(terms()).toBeEditable();
  await terms().evaluate(
    (box, [h, t]) => {
      (box as HTMLTextAreaElement).focus();
      const clipboardData = new DataTransfer();
      if (h) clipboardData.setData("text/html", h);
      clipboardData.setData("text/plain", t!);
      box.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    },
    [html, text],
  );
}

test("an empty page: it says that every save counts and that the privacy notice is missing; the terms are needed", async () => {
  await page.goto(address);
  await expect(page.getByRole("note").first()).toContainText("Every save counts at once");
  await expect(page.getByText("There is no privacy notice yet (English).")).toBeVisible();
  await expect(page.getByText("Nothing is saved yet.")).toBeVisible();
  await save();
  await expect(page.getByRole("alert").first()).toContainText("Write the terms in this language");
  await expect(terms()).toBeFocused();
  await fitsThePhone(page);
});

test("a paste keeps words, paragraphs and typed numbers, and nothing else", async () => {
  await page.goto(address);
  await paste(
    `<html><head><style>p{color:white}</style></head><body><h1 style="color:red">Article 1</h1><p style="font-size:0">1.\tFuel</p><img src="${address}/pixel.png"><ul><li>Helmet</li></ul></body></html>`,
    "Article 1\r\n\r\n4.2\tFuel\r\n•\tHelmet\u200B\r\n\u202E001\u202C end",
  );
  await expect(terms()).toHaveValue("Article 1\n\n4.2 Fuel\n- Helmet\n001 end");
  await expect(struck()).toHaveCount(0);
  // Into the middle, and Undo takes a paste back.
  await terms().evaluate((box) => (box as HTMLTextAreaElement).setSelectionRange(9, 9));
  await paste("", " and 2");
  await expect(terms()).toHaveValue("Article 1 and 2\n\n4.2 Fuel\n- Helmet\n001 end");
  await terms().press("ControlOrMeta+z");
  await expect(terms()).toHaveValue("Article 1\n\n4.2 Fuel\n- Helmet\n001 end");
});

/** Something dropped on the terms with the mouse, at the start of the line `line`. */
async function drop(line: number, html: string, text: string) {
  await expect(terms()).toBeEditable();
  return terms().evaluate(
    (box, [n, h, t]) => {
      const dataTransfer = new DataTransfer();
      if (h) dataTransfer.setData("text/html", h as string);
      if (t) dataTransfer.setData("text/plain", t as string);
      const style = getComputedStyle(box);
      const { left, top } = box.getBoundingClientRect();
      const event = new DragEvent("drop", {
        dataTransfer,
        bubbles: true,
        cancelable: true,
        clientX: left + parseFloat(style.paddingLeft) + 1,
        clientY: top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) * ((n as number) + 0.5),
      });
      box.dispatchEvent(event);
      return event.defaultPrevented;
    },
    [line, html, text],
  );
}

test("text dropped with the mouse goes the way of a paste, to where it is let go; a file changes nothing", async () => {
  await page.goto(address);
  await terms().fill("One\nTwo");
  await terms().scrollIntoViewIfNeeded();
  await drop(1, "<p>Pay <s>the old rule</s></p>", "•\tDropped\u200B\r\n");
  await expect(terms()).toHaveValue("One\n- Dropped\nTwo");
  await expect(struck()).toBeVisible();
  expect(await drop(0, "", "")).toBe(true);
  await expect(terms()).toHaveValue("One\n- Dropped\nTwo");
});

test("a real drag: words from the page come in as plain text, words moved inside the box are moved, not copied", async () => {
  await page.goto(address);
  await terms().fill("**Apple**\n\n\nPear");
  await terms().scrollIntoViewIfNeeded();
  const line = async (n: number) => {
    const box = (await terms().boundingBox())!;
    const [top, left, height] = await terms().evaluate((b) => {
      const style = getComputedStyle(b);
      return [style.paddingTop, style.paddingLeft, style.lineHeight].map(parseFloat);
    });
    return { x: box.x + left! + 8, y: box.y + top! + height! * (n + 0.5) };
  };
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 8, from.y + 4, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
  };
  await page.setViewportSize({ width: 375, height: 1800 });
  try {
    // Selected from its start to its end, so that no space comes along.
    await terms().evaluate((b) => (b as HTMLTextAreaElement).setSelectionRange(12, 15));
    await drag(await line(3), await line(1));
    await expect(terms()).toHaveValue("**Apple**\nPea\n\nr");
    const word = look().locator("strong");
    await word.selectText();
    const at = (await word.boundingBox())!;
    await drag({ x: at.x + at.width / 2, y: at.y + at.height / 2 }, await line(2));
    await expect(terms()).toHaveValue("**Apple**\nPea\nApple\nr");
  } finally {
    await page.setViewportSize({ width: 375, height: 812 });
  }
});

test("the help stands above the box and is read with it", async () => {
  await page.goto(address);
  const help = page.locator("#agreement-terms-help");
  await expect(help).toContainText("Leave an empty line between paragraphs.");
  await expect(help).toContainText("These signs work only in Terms and Privacy notice.");
  await expect(help.getByRole("listitem")).toHaveCount(6);
  await expect(terms()).toHaveAttribute("aria-describedby", /agreement-terms-help/);
  const [above, box] = [await help.boundingBox(), await terms().boundingBox()];
  expect(above!.y + above!.height).toBeLessThanOrEqual(box!.y);
});

const crossed = [
  ["a web page's s", "<p>Pay <s>the old rule</s> now</p>"],
  ["a web page's del", "<p>Pay <del>the old rule</del> now</p>"],
  ["an old page's strike", "<p>Pay <strike>the old rule</strike> now</p>"],
  [
    "Google Docs' span",
    `<b style="font-weight:normal"><span style="font-size:11pt;text-decoration:line-through;vertical-align:baseline">the old rule</span></b>`,
  ],
  [
    "a style sheet of Word's",
    `<html><head><style><!-- @page Section1 {size:595pt} span.Old {mso-style-name:Old; text-decoration:line-through;} --></style></head><body><p class=MsoNormal>Pay <span class=Old>the old rule</span></p></body></html>`,
  ],
] as const;
for (const [what, html] of crossed)
  test(`struck-through words are named: ${what}`, async () => {
    await page.goto(address);
    await paste(html, "Pay the old rule now");
    await expect(struck()).toBeVisible();
    await expect(terms()).toHaveValue("Pay the old rule now");
    // A later paste beside it doesn't make the message go; one in place of everything does.
    await paste("<p>more</p>", " more");
    await expect(struck()).toBeVisible();
    await terms().selectText();
    await paste("<p>new</p>", "new");
    await expect(struck()).toHaveCount(0);
  });

test("no false alarm: an empty crossed-out piece, a style nobody wears, underlined words", async () => {
  await page.goto(address);
  await paste(
    `<style>.x{text-decoration:line-through}</style><p><s> </s><span style="text-decoration:underline">a</span></p>`,
    "a",
  );
  await expect(terms()).toHaveValue("a");
  await expect(struck()).toHaveCount(0);
});

test("tags stay letters: typed, pasted, in the finished look and after a save", async () => {
  await page.goto(address);
  const tags = `<script>window.ran = 1</script><img src=x onerror="window.ran = 2"> **bold** &amp; <b>x</b>`;
  await paste(`<img src=x onerror="window.ran = 3"><script>window.ran = 4</script>`, tags);
  await expect(look()).toContainText(
    `<script>window.ran = 1</script><img src=x onerror="window.ran = 2"> bold &amp; <b>x</b>`,
  );
  await expect(look().locator("strong")).toHaveText("bold");
  await expect(look().locator("script, img, b")).toHaveCount(0);
  await save();
  await expect(page.getByRole("status")).toHaveText("Saved as version 1.");
  await page.reload();
  await expect(terms()).toHaveValue(tags);
  await expect(look()).toContainText("<script>window.ran = 1</script>");
  expect(await page.evaluate(() => (window as { ran?: number }).ran)).toBeUndefined();
});

test("a long agreement: headings, three levels, numbers as typed; nothing is wider than a phone", async () => {
  await page.goto(address);
  await expect(terms()).toBeEditable();
  await terms().selectText();
  await paste("", inventedText);
  await expect(look().getByRole("heading", { name: "Article 4: Bringing it back" })).toBeAttached();
  await expect(look().getByRole("heading")).toHaveCount(11);
  await expect(look()).toContainText("9.3");
  await fitsThePhone(page);
  expect(await look().evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  await page.getByLabel("Tick box 1").fill("I have a licence for this vehicle.");
  await page.getByLabel("Tick box 2").fill("I read the terms.");
  await page.getByLabel("Question", { exact: true }).fill("Cover, prices in Article 5");
  await page.getByLabel("Answer that counts as Yes").fill("Yes, I want it");
  await save();
  await expect(page.getByLabel("Answer that counts as No")).toBeFocused();
  await expect(page.getByText("A question needs both answers.")).toBeVisible();
  await page.getByLabel("Answer that counts as No").fill("No, I don't want it");
  await page.getByLabel("Your privacy notice").fill("We keep your name for the **rental**.");
  await expect(page.getByText("There is no privacy notice yet")).toHaveCount(0);
  await save();
  await expect(page.getByRole("status")).toHaveText("Saved as version 2.");
});

test("the second language asks the same; its own problems open it", async () => {
  await page.getByRole("button", { name: /^Thai/ }).click();
  await terms().fill(inventedThai);
  await expect(page.getByText("There is no privacy notice yet (Thai).")).toBeVisible();
  await page.getByRole("button", { name: /^English/ }).click();
  await expect(terms()).toHaveValue(inventedText);
  await save();
  await expect(page.getByRole("button", { name: /^Thai/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("English has a sentence in this box.")).toHaveCount(2);
  await expect(page.getByText("English has a cover question.")).toBeVisible();
  await page.getByLabel("Tick box 1").fill("ฉันมีใบขับขี่");
  await page.getByLabel("Tick box 2").fill("ฉันอ่านแล้ว");
  await page.getByLabel("Question", { exact: true }).fill("ความคุ้มครอง ดูข้อ 5");
  await page.getByLabel("Answer that counts as Yes").fill("รับ");
  await page.getByLabel("Answer that counts as No").fill("ไม่รับ");
  await save();
  await expect(page.getByRole("status")).toHaveText("Saved as version 3.");
});

test("a letter that can't be printed is refused with its line, and marked in the box", async () => {
  await page.goto(address);
  await terms().fill("One\nCall ☎ us\nThree");
  await save();
  await expect(page.getByText("Line 2: ☎ can't be printed.")).toBeVisible();
  await expect(terms()).toBeFocused();
  expect(
    await terms().evaluate((box) => {
      const { value, selectionStart, selectionEnd } = box as HTMLTextAreaElement;
      return value.slice(selectionStart, selectionEnd);
    }),
  ).toBe("Call ☎ us");
});

test("a colleague saved meanwhile: the second is told, nothing is overwritten, the text stays", async ({ baseURL }) => {
  await page.goto(address);
  const second = await page.context().newPage();
  try {
    await second.goto(baseURL + address);
    await second.getByLabel("Your terms").fill("The colleague's text");
    await second.getByRole("button", { name: "Save", exact: true }).click();
    await expect(second.getByRole("status")).toHaveText("Saved as version 4.");
    await terms().fill("My own text");
    for (let i = 0; i < 2; i++) {
      await save();
      await expect(page.locator("form").getByRole("alert")).toContainText("version 4 was saved meanwhile");
      await expect(terms()).toHaveValue("My own text");
    }
  } finally {
    await second.close();
  }
  const stored = await withLocalStackDb(
    async (c) =>
      (
        await c.query<{ version: number; terms: string }>(
          `select version, texts #>> '{en,terms}' as terms from platform.agreement_versions
           where tenant_id = $1 order by version`,
          [SHOP.id],
        )
      ).rows,
  );
  expect(stored.map((v) => v.version)).toEqual([1, 2, 3, 4]);
  expect(stored[3]!.terms).toBe("The colleague's text");
});

test("an answer that never comes: the text stays, and Save again doesn't make two", async () => {
  await page.goto(address);
  await terms().fill("Saved, but the answer is lost");
  await page.route(`**${address}`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    return route.abort();
  });
  await save();
  await expect(page.locator("form").getByRole("alert")).toContainText("it may have been saved");
  await expect(terms()).toHaveValue("Saved, but the answer is lost");
  await page.unroute(`**${address}`);
  await save();
  await expect(page.getByRole("status")).toHaveText("Saved as version 5.");
});

test("a sign-in that has ended: the text stays, and after a sign-in in another tab Save works", async () => {
  await page.goto(address);
  await terms().fill("Typed before the sign-in ended");
  const context = page.context();
  const cookies = await context.cookies();
  await context.clearCookies();
  await save();
  await expect(page.locator("form").getByRole("alert")).toContainText(
    "sign in again in another tab, then press Save",
  );
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(terms()).toHaveValue("Typed before the sign-in ended");
  await context.addCookies(cookies);
  await save();
  await expect(page.getByRole("status")).toHaveText("Saved as version 6.");
});

test("a manager opens it; staff, mechanics and drivers don't, and it is not in their menu", async () => {
  try {
    await role("manager");
    await page.goto(address);
    await expect(terms()).toBeVisible();
    for (const other of ["staff", "mechanic", "driver"]) {
      await role(other);
      await page.goto(address);
      await expect(page.getByLabel("Your terms"), other).toHaveCount(0);
      await expect(page.getByText("Page not found"), other).toBeVisible();
      await expect(page.getByRole("link", { name: "Agreement" }), other).toHaveCount(0);
    }
  } finally {
    await role("owner");
  }
});
