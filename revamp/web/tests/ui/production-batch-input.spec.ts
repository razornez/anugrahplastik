import { expect, test } from "@playwright/test";

test("production sheet stays inside the page and its controls remain tappable", async ({ page }) => {
  await page.goto("/admin/transactions/f993fa4d-b034-4ee8-bf99-7bfbd116200c?step=production", {
    waitUntil: "networkidle",
  });

  const table = page.getByTestId("production-table");
  test.skip((await table.count()) === 0, "No local production rows are available.");

  for (const column of ["Deskripsi", "Material", "Qty", "Satuan", "Selesai", "Hasil produksi"])
    await expect(table.getByRole("columnheader", { name: column, exact: true })).toBeVisible();

  const toggle = table.getByRole("button", { name: /Tandai (belum )?selesai/ }).first();
  const quantity = table.getByRole("spinbutton").first();
  const [toggleBox, quantityBox] = await Promise.all([toggle.boundingBox(), quantity.boundingBox()]);
  expect(toggleBox).not.toBeNull();
  expect(quantityBox).not.toBeNull();
  expect(toggleBox!.height).toBeGreaterThanOrEqual(36);
  expect(toggleBox!.width).toBeGreaterThanOrEqual(36);
  expect(quantityBox!.width).toBeGreaterThanOrEqual(80);
  await expect(toggle).toHaveAttribute("aria-pressed", /true|false/);

  // A wide table scrolls inside its own container; the page itself must not scroll sideways.
  const horizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(horizontalOverflow).toBeLessThanOrEqual(1);
});
