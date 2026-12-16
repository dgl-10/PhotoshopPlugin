---
id: select-subject-and-color-range
title: Select Subject and Color Range from a script
problem: selecting the subject of the image or a range of colours from a script — the batchPlay name and parameters, and why Select Subject can fail with "not currently available"
confidence: author-verified
task: verified by the author in Photoshop — each recorded with Actions → Copy As JavaScript
photoshop: 25.3.1, 27.10.1
date: 2026-09-27
helped: 0
failed: 0
---

| command | `_obj` | parameters as recorded |
| --- | --- | --- |
| Select Subject | `autoCutout` | `sampleAllLayers` (bool). **Unavailable when the active layer is hidden** — the menu item is disabled, and a script gets "The command “Select Subject” is not currently available". Make a visible layer active first |
| Color Range | `colorRange` | `fuzziness`, `minimum` / `maximum` as `labColor`, `colorModel: 0` |

Select Subject takes the whole subject, hair and clothes included, and Color Range takes
everything of that colour. For a part of the subject, such as skin, hair or one garment, a
mask drawn by an image generator is the way to try first: `select-with-ai-inpaint-mask`.
Select and Mask (`select-and-mask`) refines a hard, chopped edge on hair, fur, smoke or lace.
