'use strict';

/**
 * Guards embedded into the single Photoshop apply transaction.
 * Native creation/grouping can depend on active-layer context. Besides explicit placement,
 * compare every pre-existing layer after the write, including hidden descendants. A failed
 * invariant must roll back the original history state, not merely delete the new objects.
 */
const { SKIN_GROUP_GROWTH } = require('./body-part-uxp-script');

const SCENE_GUARD = `${SKIN_GROUP_GROWTH}
// Snapshot plain values, not live Layer objects whose properties change with the document.
function skinSceneSnapshot(container, ignoreCreated) {
    const owned = ignoreCreated ? new Set(created) : null;
    return Array.from(container.layers || []).filter(layer => !owned || !owned.has(layer.id)).map(layer => {
        // task31: skinGrowing (body-part-uxp-script.js) names the common Skin group a part is
        // written into and its parents; only their bounds may change. It is empty otherwise.
        const b = skinGrowing.has(layer.id) ? null : layer.bounds;
        // Mask link, enabled, density and feather are part of the scene so an areola
        // pixel overwrite that forgets to put a user mask back is rejected. Layers
        // created by this write are omitted by the caller, so a new Skin mask does
        // not have to match the snapshot.
        return { id: layer.id, name: layer.name, kind: String(layer.kind), visible: layer.visible,
            opacity: layer.opacity, blendMode: String(layer.blendMode),
            userMaskLinked: layer.userMaskLinked !== false,
            userMaskEnabled: layer._userMaskEnabled !== false,
            // While a locked Background is the only layer of the document, Photoshop reports no
            // mask density or feather for it, and 100 and 0 as soon as a second layer exists.
            // A missing value reads as that default, or the first write into a freshly opened
            // JPEG would always look like a changed layer.
            layerMaskDensity: Number.isFinite(layer.layerMaskDensity) ? layer.layerMaskDensity : 100,
            layerMaskFeather: Number.isFinite(layer.layerMaskFeather) ? layer.layerMaskFeather : 0,
            bounds: b ? { left: +b.left, top: +b.top, right: +b.right, bottom: +b.bottom } : null,
            children: skinSceneSnapshot(layer, ignoreCreated) };
    });
}
const skinOriginalScene = JSON.stringify(skinSceneSnapshot(doc, false));
const skinPreviousHistoryState = doc.activeHistoryState || null;
// boundsMayChange lists layer ids whose pixel bounds are allowed to differ.
// An areola re-write replaces pixels inside layers that already existed, so those
// layers and the groups that contain them change their bounds on purpose. Every
// other property (name, visibility, opacity, blend, mask link, mask density,
// mask feather, child order) is still compared, and every other layer is compared
// in full, including its bounds. Callers that pass nothing keep the strict check
// the skin, face and body-part writes have always used. The check is meant to run
// after mask reads: imaging.getLayerMask can change an existing layer as a side
// effect, and a check taken before that read would miss it.
function skinRelaxBounds(nodes, ignore) {
    return (nodes || []).map(node => {
        const copy = Object.assign({}, node);
        if (ignore.has(node.id)) copy.bounds = null;
        copy.children = skinRelaxBounds(node.children, ignore);
        return copy;
    });
}
function skinOriginalScenePreserved(boundsMayChange) {
    const current = skinSceneSnapshot(doc, true);
    if (!boundsMayChange || !boundsMayChange.length) return JSON.stringify(current) === skinOriginalScene;
    const ignore = new Set(boundsMayChange);
    return JSON.stringify(skinRelaxBounds(JSON.parse(skinOriginalScene), ignore)) === JSON.stringify(skinRelaxBounds(current, ignore));
}
`;

module.exports = { SCENE_GUARD };
