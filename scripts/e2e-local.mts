import type { ElectronApplication, Page } from "playwright-core"

/** Use the startup workspace's Local agents entry and wait for the desktop chat page. */
export async function openLocalAgents(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow({ timeout: 30_000 })
  await page.getByRole("button", { name: "Local agents", exact: true }).click({ timeout: 30_000 })
  await page.waitForURL("**/index.html", { timeout: 30_000 })
  return page
}

/** Opens a page by the name its menu gives it: the main sidebar's, or, for the others, the settings menu's. */
export async function openPage(page: Page, name: string): Promise<void> {
  const settings = page.getByRole("navigation", { name: "设置", exact: true })
  const main = page.getByRole("navigation", { name: "工作区", exact: true })
  if (["会话", "联系人", "待确认"].includes(name)) {
    if (await settings.isVisible()) await settings.getByRole("button", { name: "返回", exact: true }).click()
    await main.getByRole("button", { name }).click()
    return
  }
  if (!(await settings.isVisible())) await page.locator(".sidebar-foot").getByRole("button", { name: "设置" }).click()
  await settings.getByRole("button", { name }).click()
}
