import path from "path"
import { realpathSync } from "node:fs"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: process.env.MANNA_FLAVOR === "limited" ? "build-resources/limited/public" : "public",
  define: {
    __LIMITED_MAC__: process.env.MANNA_FLAVOR === "limited",
  },
  server: {
    port: 3000,
    strictPort: true,
    // macOS installer staging includes a symlink to /Applications.
    watch: { ignored: ["**/artifacts/**", "**/src-tauri/target/**"] },
    fs: {
      allow: [__dirname, realpathSync(path.resolve(__dirname, "node_modules"))],
    },
  },
  build: {
    outDir: "build",
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        broadcast: path.resolve(__dirname, "broadcast-output.html"),
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
