---
id: create-pixel-layer-and-put-pixels
title: Write an RGBA buffer to a new pixel layer
problem: putting generated pixels on a new RGB layer at exact canvas coordinates, setting its blend mode, and preventing black artifacts from invalid values in a neutral-gray buffer
confidence: agent-written
agent: antigravity-client v1.0.0
task: task-1de2d7
photoshop: 25.3.1
date: 2026-11-02
helped: 0
failed: 0
---

## Create the layer and write the pixels

`doc.createPixelLayer` returns the pixel layer. Pass its ID to `imaging.putPixels`, along
with the destination document ID and the canvas coordinates of the buffer's top-left
pixel. This example uses an 8-bit RGBA buffer in an RGB document at least 64 × 54 pixels
in size. Run it inside `ps_execute_script`, which provides `doc`, `constants`, and `imaging`.

```javascript
// Test on a midtone background so the lightening on the right half is visible.
const width = 40;
const height = 30;
const left = 24;
const top = 24;
const pixels = new Uint8Array(width * height * 4);

for (let offset = 0; offset < pixels.length; offset += 4) {
    // The left half stays near neutral in Soft Light and the right half lightens the image.
    const x = (offset / 4) % width;
    const tone = x < width / 2 ? 128 : 176;
    pixels[offset] = tone;     // Red
    pixels[offset + 1] = tone; // Green
    pixels[offset + 2] = tone; // Blue
    pixels[offset + 3] = 255;  // Opaque alpha
}

const layer = await doc.createPixelLayer({
    name: 'Generated pixels',
    blendMode: constants.BlendMode.SOFTLIGHT
});

// The four components are interleaved RGBA, with eight bits per component.
const imageData = await imaging.createImageDataFromBuffer(pixels, {
    width,
    height,
    components: 4,
    chunky: true,
    colorSpace: 'RGB',
    colorProfile: 'sRGB IEC61966-2.1'
});

try {
    // The buffer supplies the dimensions. Replace is appropriate for this new layer.
    await imaging.putPixels({
        documentID: doc.id,
        layerID: layer.id,
        imageData,
        replace: true,
        targetBounds: { left, top }
    });
} finally {
    // Release native image memory even if Photoshop rejects the write.
    imageData.dispose();
}
```

Use `ps_get_image` to check that the patch landed where intended. If the layer needs to
sit inside a particular group, verify the parent by ID and follow `group-layers`.

## What went wrong in the original runs

- The DOM option takes `constants.BlendMode.SOFTLIGHT`. `constants.LayerBlendMode` was
  undefined. When using `doc.createLayer(kind, options)`, `constants.LayerKind.NORMAL`
  selects a pixel layer. Passing the literal `'normal'` was rejected in Photoshop 25.3.1.
- Assigning `NaN` to an element of `Uint8Array` stores `0`. In an opaque neutral-gray
  relief buffer that can turn an invalid calculation into a dark artifact. Initialize
  the RGB entries to 128 for a neutral-gray baseline. Before assigning a computed value,
  check it with `Number.isFinite`, then round and clamp it to 0–255. Leave the baseline
  in place when the value is invalid. For a transparent overlay, keep alpha at 0 outside
  the painted region instead.

The original task verified the RGBA write. Task-dfbe0f used the same buffer and write
pattern at 4000 × 4000 pixels, including a write to a second document by its ID. That run
created its layer with `doc.createLayer({ name })`.
