import type { ElectronApplication, Page } from "playwright-core"

/** Use the startup workspace's Local agents entry and wait for the desktop chat page. */
export async function openLocalAgents(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow({ timeout: 30_000 })
  await page.getByRole("button", { name: "Local agents", exact: true }).click({ timeout: 30_000 })
  await page.waitForURL("**/index.html", { timeout: 30_000 })
  return page
}
