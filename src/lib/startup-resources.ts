import { invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"

export async function checkStartupResources(): Promise<void> {
  let issues: string[]
  try {
    const health = await invoke<{ issues: string[] }>("get_resource_health")
    issues = health.issues
  } catch {
    issues = ["Manna could not check its Bible and detection files. Close and reopen the app when your service is finished."]
  }
  if (issues.length) {
    toast.error("Manna files need attention", {
      id: "startup-resources",
      description: issues.slice(0, 3).join("\n") + (issues.length > 3 ? `\n${issues.length - 3} more file issues are recorded in the app log.` : ""),
      duration: Infinity,
      closeButton: true,
    })
  }
}
