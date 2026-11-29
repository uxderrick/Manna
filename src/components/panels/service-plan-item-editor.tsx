import { useState, useEffect } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import type { PlanItem, PlanItemPayload } from "@/types"
import { parsePlanItem } from "@/types"
import { useServicePlan } from "@/hooks/use-service-plan"
import { useAnnouncementDialogStore } from "@/lib/announcement-dialog"

interface Props {
  item: PlanItem | null
  onClose: () => void
}

export function ServicePlanItemEditor({ item, onClose }: Props) {
  const { updateItem } = useServicePlan()
  const [label, setLabel] = useState("")
  const [autoAdvance, setAutoAdvance] = useState<string>("")
  const [blankShowLogo, setBlankShowLogo] = useState(true)
  const [blankImageUrl, setBlankImageUrl] = useState<string | undefined>(undefined)
  const [blankImageLabel, setBlankImageLabel] = useState("")

  useEffect(() => {
    if (item && parsePlanItem(item)?.type === "announcement") {
      useAnnouncementDialogStore.getState().openAnnouncementForEdit(item)
      onClose()
    }
  }, [item, onClose])

  const [previousItem, setPreviousItem] = useState<PlanItem | null>(null)
  if (item !== previousItem) {
    setPreviousItem(item)
    if (item) {
      const parsed = parsePlanItem(item)
      if (parsed?.type === "section") setLabel(parsed.label)
      else if (parsed?.type === "blank") {
        setBlankShowLogo(parsed.showLogo)
        setBlankImageUrl(parsed.imageUrl)
        setBlankImageLabel(parsed.imageLabel ?? "")
      }
      setAutoAdvance(item.autoAdvanceSeconds?.toString() ?? "")
    }
  }

  if (!item) return null
  const parsed = parsePlanItem(item)
  if (!parsed) return null
  // Announcements are handled by AnnouncementDialog (redirected in useEffect
  // above). Render nothing to avoid a one-frame flash of the old editor.
  if (parsed.type === "announcement") return null

  const pickImage = () => {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = "image/*"
    input.onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = () => setBlankImageUrl(reader.result as string)
      reader.readAsDataURL(file)
    }
    input.click()
  }

  const save = async () => {
    let payload: PlanItemPayload
    if (parsed.type === "section") {
      payload = { type: "section", label }
    } else if (parsed.type === "blank") {
      payload = {
        type: "blank",
        showLogo: blankShowLogo,
        ...(blankImageUrl ? { imageUrl: blankImageUrl } : {}),
        ...(blankImageLabel.trim() ? { imageLabel: blankImageLabel.trim() } : {}),
      }
    } else {
      onClose()
      return
    }
    const seconds = autoAdvance.trim() === "" ? null : Number(autoAdvance)
    await updateItem(item, payload, Number.isFinite(seconds) ? (seconds as number | null) : null)
    onClose()
  }

  return (
    <Drawer open={item != null} onOpenChange={(o) => !o && onClose()}>
      <DrawerContent className="left-1/2 right-auto max-h-[85vh] w-full max-w-2xl -translate-x-1/2">
        <DrawerHeader>
          <DrawerTitle>
            Edit {parsed.type === "blank" ? "blank slide" : "section"}
          </DrawerTitle>
        </DrawerHeader>
        <div className="flex flex-col gap-3 overflow-y-auto px-4 pb-2">
          {parsed.type === "section" ? (
            <div>
              <label className="text-xs font-medium">Label</label>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
          ) : parsed.type === "blank" ? (
            <>
              <div>
                <label className="text-xs font-medium">Image</label>
                <div className="mt-1 flex flex-col gap-2">
                  {blankImageUrl && (
                    <img
                      src={blankImageUrl}
                      alt="Blank slide image"
                      className="max-h-40 rounded-md border bg-black object-contain"
                    />
                  )}
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={pickImage}>
                      {blankImageUrl ? "Replace image" : "Upload image"}
                    </Button>
                    {blankImageUrl && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setBlankImageUrl(undefined)}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              </div>
              {blankImageUrl && (
                <div>
                  <label className="text-xs font-medium">Image label (optional)</label>
                  <Input
                    value={blankImageLabel}
                    onChange={(e) => setBlankImageLabel(e.target.value)}
                    placeholder="e.g. Welcome, Offering, Communion"
                  />
                </div>
              )}
              {!blankImageUrl && (
                <div className="flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2">
                  <label className="text-xs font-medium">Show church logo (EWC)</label>
                  <input
                    type="checkbox"
                    checked={blankShowLogo}
                    onChange={(e) => setBlankShowLogo(e.target.checked)}
                  />
                </div>
              )}
            </>
          ) : null}
          <div>
            <label className="text-xs font-medium">Auto-advance (seconds, blank = manual)</label>
            <Input
              type="number"
              min={0}
              value={autoAdvance}
              onChange={(e) => setAutoAdvance(e.target.value)}
            />
          </div>
        </div>
        <DrawerFooter className="flex flex-row justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save}>Save</Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
