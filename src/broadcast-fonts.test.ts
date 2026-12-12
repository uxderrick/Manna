// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

it.each(["index.html", "broadcast-output.html"])(
  "%s links the bundled font stylesheet in the document head",
  (page) => {
    const html = readFileSync(page, "utf8")
    const doc = new DOMParser().parseFromString(html, "text/html")
    const stylesheet = doc.head.querySelector(
      'link[rel="stylesheet"][href="/src/styles/fonts.css"]'
    )
    expect(stylesheet).not.toBeNull()

    const css = readFileSync("src/styles/fonts.css", "utf8")
    for (const font of [
      "@fontsource-variable/geist",
      "@fontsource-variable/source-serif-4",
      "@fontsource/geist-mono",
      "@fontsource-variable/inter",
    ]) {
      expect(css).toContain(`@import "${font}"`)
    }
  }
)
