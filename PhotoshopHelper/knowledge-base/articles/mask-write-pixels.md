---
id: mask-write-pixels
title: Write your own pixels into a layer mask — a new mask, or one the layer already has
problem: writing grayscale data into a new or existing layer mask, fixing a write that reads back correctly but does not update the image, replacing a mask from a selection, and turning a mask off or on
confidence: author-verified
task: verified in Photoshop 25.3.1 — reproduction of the existing-mask trap, the standard selection/fill workaround, and layerMaskFeather
photoshop: 24.0 and later; the existing-mask trap verified on 25.3.1
date: 2026-10-22
helped: 0
failed: 0
---

## A new mask: two steps

Create an empty mask with `batchPlay`, then write the pixels with the Imaging API. The
plugin uses this sequence when placing a generated result back into a document
(`modules/ps.js`). The Skin Texture builder explicitly sets `replace: false` for a
bounded write into the newly created mask.

```js
// 1. Create an empty mask on the currently selected layer.
await action.batchPlay([{
    _obj: 'make',
    at: { _ref: 'channel', _enum: 'channel', _value: 'mask' },
    new: { _class: 'channel' },
    using: { _enum: 'userMaskEnabled', _value: 'hideAll' }
}], { synchronousExecution: true });

// 2. Write the buffer at its canvas origin and preserve the rest of the black mask.
await imaging.putLayerMask({
    documentID: doc.id,
    layerID: layer.id,
    imageData: psImageData,
    replace: false,
    targetBounds: { left, top }
});
```

`using` takes `hideAll` for a black mask or `revealAll` for a white one. Start from
`hideAll` when your data covers only part of the document: everything you do not write
stays hidden, which is usually what you want.

For a bounded write, `targetBounds` gives the origin. The buffer supplies the width and
height. The [Imaging API](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/imaging#putlayermask)
documents `replace: true` as the default, which discards the existing mask when writing.
Use `replace: false` to keep pixels outside the buffer in the initialized mask.

## Building the pixel data

`putLayerMask` wants a `PhotoshopImageData`, not a raw buffer. A mask is one grayscale
component:

```js
const psImageData = await imaging.createImageDataFromBuffer(maskBuffer, {
    width: maskWidth,
    height: maskHeight,
    components: 1,
    chunky: false,
    colorProfile: 'Gray Gamma 2.2',
    colorSpace: 'Grayscale'
});
```

`maskBuffer` is a `Uint8Array` of `width * height` bytes: 255 where the layer shows
through, 0 where it is hidden.

## The trap: the layer already has a mask

A new adjustment layer can already have a white mask, or a mask from an active selection
(task-01054e). An agent wrote a full-canvas buffer into an existing white mask with
`imaging.putLayerMask` (0 outside a small rectangle, real values inside,
`targetBounds` from 0,0). Reading the mask back with `imaging.getLayerMask` gave the right
values. But the image, checked with `ps_get_image`, still showed the adjustment outside the
rectangle, as if the mask were still white there: a visible rectangular edge. Writing the
same buffer again changed nothing, also in later, separate calls (task-1ee418, Photoshop
25.3.1).

Cause not found. A guess, not verified: Photoshop keeps the area where a mask has
non-uniform content and does not widen it after a raw `putLayerMask` write.

There are two ways round it.

### Your own pixels: delete the mask, then make a new one

With the layer selected, delete its mask, then do the two steps above as for a new mask:

```js
await action.batchPlay([{
    _obj: 'delete',
    _target: [{ _ref: 'channel', _enum: 'channel', _value: 'mask' }]
}], { synchronousExecution: true });
```

Reported by an agent (task-0b130a, Photoshop 27): delete, then `make` with `hideAll`, then
`putLayerMask` worked on 8 adjustment layers, and the image updated. Not checked by the
author.

If the replacement is already an active selection, delete the old mask as above and
create the new one with `revealSelection`. The descriptor is in `select-with-ai-inpaint-mask`,
under “Use the selection”. In task-01054e this worked on an adjustment layer and on
smart-object copies. Save the person's selection first if you need to change it to prepare
the replacement. See `restore-the-persons-selection`.

### A shape: edit the mask with ordinary commands

When what you need is a shape rather than your own pixels, edit the existing mask with
ordinary Photoshop commands instead; these always redraw the image:

```js
// Target the layer and its mask channel.
await action.batchPlay([{ _obj: "select", _target: [{ _ref: "layer", _id: layerId }], makeVisible: false }], { synchronousExecution: true });
await action.batchPlay([{ _obj: "select", _target: [{ _ref: "channel", _enum: "channel", _value: "mask" }] }], { synchronousExecution: true });

// Select the area that should stay, invert, fill the rest of the mask with black.
await doc.selection.selectRectangle({ top, left, bottom, right }, constants.SelectionType.REPLACE);
await doc.selection.inverse();
await action.batchPlay([{
    _obj: "fill",
    using: { _enum: "fillContents", _value: "black" },
    opacity: { _unit: "percentUnit", _value: 100 },
    mode: { _enum: "blendMode", _value: "normal" }
}], { synchronousExecution: true });

// Clean up: drop the selection, target the image again.
await doc.selection.deselect();
await action.batchPlay([{ _obj: "select", _target: [{ _ref: "channel", _enum: "channel", _value: "RGB" }], makeVisible: false }], { synchronousExecution: true });
```

In task-1ee418, `ps_get_image` afterwards showed the edge gone and the pixels outside the
rectangle identical to the original.

## Check the image, not only the mask

After any mask write, look at the image with `ps_get_image`, not only at the mask data with
`imaging.getLayerMask`: in the case above the two disagreed.

## Feathering

If the person may want to adjust the softness afterwards, Photoshop's own mask feather
suits better than blurring the buffer: it stays live and can be dragged in the Properties
panel:

```js
layer.layerMaskFeather = radiusInPixels;
```

## Turning a mask off and on

Disable Layer Mask is a `set` on the layer itself, not on its mask channel:

```js
await action.batchPlay([{
    _obj: 'set',
    _target: [{ _ref: 'layer', _id: layerId }],
    to: { _obj: 'layer', userMaskEnabled: false } // true turns it back on
}], {});
```

Read the state back with `get` (`read-layer-settings`): `hasUserMask`, and `userMaskEnabled`,
which is missing when there is no mask. Two forms aimed at the mask channel came back as
`{ _obj: "error" }` with -25920 ("not currently available") instead of throwing:
`{ _obj: 'disable', _target: [{ _ref: 'channel', _enum: 'channel', _value: 'mask' }] }` and a
`set` on that channel with `to: { _obj: 'userMask', userMaskEnabled: false }` (task-c5fd75;
all of this rechecked in Photoshop 25.3.1, 2026-11-11).
